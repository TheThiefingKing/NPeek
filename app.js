window.NPEEK_LICENSE_API_URL =
  "https://script.google.com/macros/s/AKfycbyCfxlQKCBCzsXRTLjeR59IsHlfvfzpHHCwMS2JPdIdvBcc-FgkeowRC8DuYyJJc33V/exec";

function boot(config) {
  "use strict";
  const BASE = config.origin;
  const API = "/exam-service/api/ExaminationHall";
  const SETTINGS_KEY = "npeek-pro-settings-v1";
  const DEFAULTS = {
    pageSize: 100,
    delay: 0,
    retries: 1,
    retryEnabled: true,
    concurrency: 3,
    timeoutMs: 25000,
  };
  const $ = (s, root = config.container || document) => root.querySelector(s);
  const $$ = (s, root = config.container || document) => [
    ...root.querySelectorAll(s),
  ];
  const main = $("#main");
  const refreshControl = document.getElementById("npeek-refresh-all");
  if (refreshControl)
    refreshControl.addEventListener("click", refreshEverything);
  const esc = (v) =>
    String(v ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const yes = (v) =>
    v === true || v === 1 || v === "1" || String(v).toLowerCase() === "true";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (v, min, max, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
  };
  const stamp = () => new Date().toLocaleTimeString();
  function loadSettings() {
    try {
      const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
      const migrated = s.efficiencyVersion !== 2;
      const settings = {
        pageSize: migrated
          ? DEFAULTS.pageSize
          : clamp(s.pageSize, 1, 100, DEFAULTS.pageSize),
        delay: migrated
          ? DEFAULTS.delay
          : clamp(s.delay, 0, 10000, DEFAULTS.delay),
        retries: clamp(s.retries, 0, 3, DEFAULTS.retries),
        retryEnabled: s.retryEnabled !== false,
        concurrency: migrated
          ? DEFAULTS.concurrency
          : clamp(s.concurrency, 1, 4, DEFAULTS.concurrency),
        timeoutMs: DEFAULTS.timeoutMs,
        efficiencyVersion: 2,
      };
      if (migrated)
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      return settings;
    } catch {
      return { ...DEFAULTS, efficiencyVersion: 2 };
    }
  }
  const state = {
    licenceType: config.licenceType === "pro" ? "pro" : "regular",
    licenceKey: "",
    years: "2026",
    settings: loadSettings(),
    tests: [],
    selected: new Set(),
    exams: [],
    errors: [],
    traces: [],
    logs: [],
    currentRequest: null,
    page: "tests",
    fetching: false,
    loadingCatalogue: false,
    refreshing: false,
    questionExam: "",
    questionSubject: "all",
    questionStatus: "all",
    questionSearch: "",
    selectedQuestion: null,
    compareLeftKey: "",
    compareRightKey: "",
    sorts: {
      tests: { key: "date", dir: -1 },
      overview: { key: "date", dir: -1 },
      subjects: { key: "name", dir: 1 },
    },
  };
  let questionIndexCache = null;
  const inFlightRequests = new Map();
  async function mapConcurrent(items, limit, worker) {
    const results = new Array(items.length);
    let cursor = 0;
    const workerCount = Math.min(items.length, Math.max(1, Number(limit) || 1));
    const workers = Array.from({ length: workerCount }, async () => {
      while (true) {
        const index = cursor++;
        if (index >= items.length) return;
        results[index] = await worker(items[index], index);
      }
    });
    await Promise.all(workers);
    return results;
  }
  async function api(path, method = "GET", body, operation = "API request") {
    const key =
      method +
      " " +
      path +
      " " +
      (body === undefined ? "" : JSON.stringify(body));
    if (inFlightRequests.has(key)) return inFlightRequests.get(key);
    const pending = apiCore(path, method, body, operation);
    inFlightRequests.set(key, pending);
    try {
      return await pending;
    } finally {
      if (inFlightRequests.get(key) === pending) inFlightRequests.delete(key);
    }
  }
  function setStatus(v) {
    $("#status").textContent = v;
  }
  function persistSettings() {
    state.settings.efficiencyVersion = 2;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  }
  function safeError(error) {
    return String(error?.message || error)
      .replace(/Bearer\s+[^\s"']+/gi, "Bearer [REDACTED]")
      .replace(/(authorization|token)(\s*[:=]\s*)[^,\s}]+/gi, "$1$2[REDACTED]");
  }
  function addLog(level, message, detail = "") {
    state.logs.unshift({
      time: stamp(),
      level,
      message: String(message),
      detail: String(detail || ""),
    });
    state.logs = state.logs.slice(0, 250);
    if (level === "error") {
      state.errors.unshift({
        time: stamp(),
        stage: "Workbench",
        error: String(message),
        detail: String(detail || ""),
      });
      state.errors = state.errors.slice(0, 100);
    }
  }
  function safePayload(value) {
    if (value === undefined) return "";
    try {
      return JSON.stringify(value, (key, val) =>
        /token|authorization|password|secret|cookie/i.test(key)
          ? "[REDACTED]"
          : val,
      );
    } catch {
      return "[unavailable]";
    }
  }
  async function apiCore(
    path,
    method = "GET",
    body,
    operation = "API request",
  ) {
    const headers = { Accept: "application/json", Authorization: config.token };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const trace = {
      time: stamp(),
      operation,
      method,
      path,
      payload: safePayload(body),
      status: "Pending",
      duration: "—",
      snippet:
        "await api(" +
        JSON.stringify(path) +
        (method === "GET" ? "" : ", " + JSON.stringify(method)) +
        (body === undefined ? "" : ", " + safePayload(body)) +
        ");",
    };
    state.traces.unshift(trace);
    state.traces = state.traces.slice(0, 100);
    state.currentRequest = trace;
    const attempts = state.settings.retryEnabled
      ? state.settings.retries + 1
      : 1;
    let lastError;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const started = performance.now();
      try {
        let result;
        if (config.embedded) {
          let currentUser = {};
          try {
            currentUser = JSON.parse(
              localStorage.getItem("user-detail") || "{}",
            );
          } catch {
            currentUser = {};
          }
          const currentToken = currentUser.token || "";
          if (!currentToken) {
            throw new Error(
              "Your NTSC session is no longer available. Sign in to NTSC and launch NPeek again.",
            );
          }
          config.token = currentToken.startsWith("Bearer ")
            ? currentToken
            : "Bearer " + currentToken;
          headers.Authorization = config.token;
          const controller = new AbortController();
          const timeoutId = setTimeout(
            () => controller.abort(),
            state.settings.timeoutMs || 25000,
          );
          try {
            const nativeResponse = await fetch(BASE + path, {
              method,
              credentials: "include",
              cache: "no-store",
              headers,
              body: body === undefined ? undefined : JSON.stringify(body),
              signal: controller.signal,
            });
            result = {
              status: nativeResponse.status,
              statusText: nativeResponse.statusText,
              text: await nativeResponse.text(),
            };
          } finally {
            clearTimeout(timeoutId);
          }
        } else {
          const portalTabs = await chrome.tabs.query({});
          const portal = portalTabs.find(
            (t) => t.url && t.url.startsWith(BASE),
          );
          if (!portal) {
            throw new Error(
              "NTSC portal tab is not open. Open NTSC and sign in, then try again.",
            );
          }
          const sessionResult = await chrome.scripting.executeScript({
            target: { tabId: portal.id },
            world: "MAIN",
            func: () => {
              try {
                const u = JSON.parse(
                  localStorage.getItem("user-detail") || "{}",
                );
                return { token: u.token || "" };
              } catch {
                return { token: "" };
              }
            },
          });
          const freshToken = sessionResult?.[0]?.result?.token;
          if (!freshToken) {
            throw new Error(
              "NTSC login session was not found. Sign in to NTSC, then try again.",
            );
          }
          const authToken = freshToken.startsWith("Bearer ")
            ? freshToken
            : "Bearer " + freshToken;
          config.portalTabId = portal.id;
          config.token = authToken;
          const executed = await chrome.scripting.executeScript({
            target: { tabId: portal.id },
            world: "MAIN",
            func: async ({ url, method, headers, body }) => {
              const response = await fetch(url, {
                method,
                credentials: "include",
                cache: "no-store",
                headers,
                body,
              });
              return {
                status: response.status,
                statusText: response.statusText,
                text: await response.text(),
              };
            },
            args: [
              {
                url: BASE + path,
                method,
                headers: { ...headers, Authorization: authToken },
                body: body === undefined ? undefined : JSON.stringify(body),
              },
            ],
          });
          result = executed?.[0]?.result;
          if (!result)
            throw new Error("NTSC page did not return an API response.");
        }
        const httpStatus = Number(result.status) || 0;
        const response = {
          status: httpStatus,
          statusText: result.statusText || "Unknown status",
          ok: httpStatus >= 200 && httpStatus < 300,
        };
        const text = typeof result.text === "string" ? result.text : "";
        let json;
        try {
          json = text ? JSON.parse(text) : {};
        } catch {
          throw new Error("HTTP " + response.status + ": non-JSON response");
        }
        if (!response.ok) {
          const serverMessage =
            json && (json.message || json.error || json.title);
          throw new Error(
            "HTTP " +
              response.status +
              ": " +
              (serverMessage || response.statusText),
          );
        }
        if (json.statusCode !== undefined && Number(json.statusCode) !== 200) {
          throw new Error(json.message || "API status " + json.statusCode);
        }
        trace.status = response.status + " OK";
        trace.duration = Math.round(performance.now() - started) + " ms";
        trace.attempt = attempt;
        trace.response =
          "JSON received" +
          (Array.isArray(json.data?.result)
            ? " · " + json.data.result.length + " rows"
            : "");
        state.currentRequest = null;
        return json;
      } catch (error) {
        lastError = error;
        trace.status = "Error";
        trace.duration = Math.round(performance.now() - started) + " ms";
        trace.attempt = attempt;
        trace.error = safeError(error);
        const message = safeError(error);
        const retryable =
          /HTTP (429|5\d\d)/.test(message) || !/HTTP \d{3}/.test(message);
        if (attempt < attempts && retryable) {
          const backoff = Math.max(
            500,
            state.settings.delay * Math.pow(2, attempt),
          );
          addLog("warn", "Temporary request failure; retrying", message);
          await sleep(backoff);
          continue;
        }
        state.currentRequest = null;
        addLog("error", operation + " failed", message);
        throw new Error(message);
      }
    }
    state.currentRequest = null;
    throw new Error(safeError(lastError || "Request failed"));
  }
  function parseSortableDate(value) {
    if (value instanceof Date) {
      const time = value.getTime();
      return Number.isFinite(time) ? time : null;
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      if (Math.abs(value) >= 1e9) {
        return Math.abs(value) < 1e12 ? value * 1000 : value;
      }
      return null;
    }
    const text = String(value ?? "").trim();
    if (!text) return null;
    const dayFirst = text.match(
      /^(\d{1,2})[\/. -](\d{1,2})[\/. -](\d{4})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/,
    );
    const yearFirst = text.match(
      /^(\d{4})[\/. -](\d{1,2})[\/. -](\d{1,2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/,
    );
    const makeUtc = (year, month, day, hour = 0, minute = 0, second = 0) => {
      if (
        month < 1 ||
        month > 12 ||
        day < 1 ||
        day > 31 ||
        hour > 23 ||
        minute > 59 ||
        second > 59
      )
        return null;
      const date = new Date(0);
      date.setUTCFullYear(year, month - 1, day);
      date.setUTCHours(hour, minute, second, 0);
      if (
        date.getUTCFullYear() !== year ||
        date.getUTCMonth() !== month - 1 ||
        date.getUTCDate() !== day
      )
        return null;
      return date.getTime();
    };
    if (dayFirst) {
      return makeUtc(
        Number(dayFirst[3]),
        Number(dayFirst[2]),
        Number(dayFirst[1]),
        Number(dayFirst[4] || 0),
        Number(dayFirst[5] || 0),
        Number(dayFirst[6] || 0),
      );
    }
    if (yearFirst) {
      return makeUtc(
        Number(yearFirst[1]),
        Number(yearFirst[2]),
        Number(yearFirst[3]),
        Number(yearFirst[4] || 0),
        Number(yearFirst[5] || 0),
        Number(yearFirst[6] || 0),
      );
    }
    if (/[a-zA-Z]|T|Z|[+-]\d{2}:?\d{2}$/.test(text)) {
      const parsed = Date.parse(text);
      if (!Number.isNaN(parsed)) return parsed;
    }
    return null;
  }
  function compareValues(a, b) {
    if (a === null || a === undefined || a === "") {
      return b === null || b === undefined || b === "" ? 0 : 1;
    }
    if (b === null || b === undefined || b === "") return -1;
    const dateA = parseSortableDate(a);
    const dateB = parseSortableDate(b);
    if (dateA !== null && dateB !== null) {
      return dateA - dateB;
    }
    if (
      typeof a === "number" ||
      typeof b === "number" ||
      (String(a).trim() !== "" &&
        String(b).trim() !== "" &&
        Number.isFinite(Number(a)) &&
        Number.isFinite(Number(b)))
    ) {
      return Number(a) - Number(b);
    }
    return String(a).localeCompare(String(b), undefined, {
      numeric: true,
      sensitivity: "base",
    });
  }
  function sortRows(rows, table, getters) {
    const spec = state.sorts[table];
    if (!spec || !getters[spec.key]) return [...rows];
    return [...rows].sort(
      (a, b) =>
        compareValues(getters[spec.key](a), getters[spec.key](b)) * spec.dir,
    );
  }
  function sortHeader(table, key, label) {
    const s = state.sorts[table];
    const arrow = s.key === key ? (s.dir === 1 ? "↑" : "↓") : "↕";
    return ` <th> <button class="sorthead" data-sort-table="${table}" data-sort-key="${key}"> ${esc(label)} <span class="sortarrow">${arrow}</span> </button> </th> `;
  }
  function bindSorting(table, redraw) {
    $$('[data-sort-table="' + table + '"]').forEach((button) => {
      button.onclick = () => {
        const spec = state.sorts[table];
        const key = button.dataset.sortKey;
        if (spec.key === key) {
          spec.dir *= -1;
        } else {
          spec.key = key;
          spec.dir = 1;
        }
        redraw();
      };
    });
  }
  const testKey = (t) => String(t.__year) + ":" + String(t.id);
  const attended = (t) => yes(t.isAttendExam);
  const submitted = (t) => yes(t.isSubmitedExam);
  const fetchable = (t) => attended(t) && submitted(t);
  const published = (t) => yes(t.isPublish);
  function availability(t) {
    if (t.isAttendExam === undefined || t.isAttendExam === null)
      return "STATUS UNAVAILABLE";
    if (!attended(t)) return "NOT ATTENDED";
    if (t.isSubmitedExam === undefined || t.isSubmitedExam === null)
      return "STATUS UNAVAILABLE";
    if (!submitted(t)) return "NOT SUBMITTED";
    if (t.isPublish === undefined || t.isPublish === null)
      return "PUBLICATION UNKNOWN";
    return published(t) ? "PUBLISHED" : "EARLY ACCESS";
  }
  function availabilityRank(t) {
    return (
      {
        PUBLISHED: 1,
        "EARLY ACCESS": 2,
        "NOT SUBMITTED": 3,
        "NOT ATTENDED": 4,
        "PUBLICATION UNKNOWN": 5,
        "STATUS UNAVAILABLE": 6,
      }[availability(t)] || 7
    );
  }
  function availabilityBadge(t) {
    const status = availability(t);
    let css = "neutral";
    if (status === "PUBLISHED") css = "published";
    if (status === "EARLY ACCESS") css = "early";
    if (status === "NOT ATTENDED") css = "notattended";
    if (status === "NOT SUBMITTED") css = "notsubmitted";
    return `<span class="pill ${css}">${status}</span>${status === "EARLY ACCESS" && !isPro() ? '<span class="pro-lock">✦ PRO</span>' : ""}`;
  }
  async function loadCatalogue() {
    if (state.loadingCatalogue) return;
    const fetchStarted = performance.now();
    state.loadingCatalogue = true;
    const loadButton = $("#loadCatalogue");
    if (loadButton) loadButton.disabled = true;
    try {
      setStatus("Preparing catalogue…");
      const years = [
        ...new Set(
          state.years
            .split(/[ ,;]+/)
            .map(Number)
            .filter((x) => Number.isInteger(x) && x >= 2000 && x <= 2100),
        ),
      ];
      if (!years.length)
        throw new Error("Enter valid academic years, e.g. 2026, 2025.");
      const perYear = await mapConcurrent(
        years,
        Math.min(2, state.settings.concurrency),
        async (year, yearIndex) => {
          let page = 1,
            total = null;
          const all = [];
          while (page <= 1000) {
            setStatus("Loading catalogue · " + year + " · page " + page);
            const payload = {
              searchKey: "",
              pageNumber: page,
              pageSize: state.settings.pageSize,
              id: 0,
              academicYear: year,
            };
            const json = await api(
              API + "/GetTests",
              "POST",
              payload,
              "Load tests · " + year + " · page " + page,
            );
            const d = json.data || {};
            if (d.totalRecord !== undefined) total = Number(d.totalRecord);
            const rows = Array.isArray(d.result) ? d.result : [];
            all.push(...rows);
            if (
              !rows.length ||
              (total !== null &&
                Number.isFinite(total) &&
                all.length >= total) ||
              rows.length < state.settings.pageSize
            )
              break;
            page++;
            if (state.settings.delay > 0) await sleep(state.settings.delay);
          }
          const unique = new Map(
            all.filter((t) => t && t.id != null).map((t) => [String(t.id), t]),
          );
          return [...unique.values()].map((t) => ({ ...t, __year: year }));
        },
      );
      const freshTests = perYear.flat();
      freshTests.sort((a, b) => compareValues(a.examDate, b.examDate) * -1);
      state.tests = freshTests;
      state.selected.clear();
      const elapsed = ((performance.now() - fetchStarted) / 1000).toFixed(1);
      setStatus("Loaded " + state.tests.length + " tests · " + elapsed + "s");
      addLog(
        "success",
        "Catalogue loaded",
        state.tests.length +
          " tests · page size " +
          state.settings.pageSize +
          " · " +
          elapsed +
          "s",
      );
      render();
      return true;
    } catch (error) {
      setStatus("Catalogue error");
      addLog("error", "Catalogue load failed", safeError(error));
      alert(safeError(error));
      return false;
    } finally {
      state.loadingCatalogue = false;
      const button = $("#loadCatalogue");
      if (button) button.disabled = false;
    }
  }
  async function appeared(test) {
    let page = 1;
    const rows = [];
    let metadata = {};
    while (page <= 1000) {
      const json = await api(
        API + "/GetAppearedResult",
        "POST",
        { id: test.id, pageNumber: page, pageSize: state.settings.pageSize },
        "Appeared results · " + test.id + " · page " + page,
      );
      const d = json.data || {};
      if (page === 1) {
        metadata = {
          paperName: d.paperName,
          totalSubjectMarks: d.totalSubjectMarks,
          totalRecord: d.totalRecord,
        };
      }
      const next = Array.isArray(d.result) ? d.result : [];
      rows.push(...next);
      if (
        !next.length ||
        (d.totalRecord !== undefined && rows.length >= Number(d.totalRecord)) ||
        next.length < state.settings.pageSize
      ) {
        break;
      }
      page++;
      if (state.settings.delay > 0) await sleep(state.settings.delay);
    }
    return { rows, metadata };
  }
  async function fetchSelected() {
    if (state.fetching) {
      alert("A fetch is already running.");
      return;
    }
    const selectedAll = state.tests.filter(
      (t) => state.selected.has(testKey(t)) && fetchable(t),
    );
    const blockedEarly = selectedAll.filter(
      (t) => availability(t) === "EARLY ACCESS",
    );
    if (!isPro() && blockedEarly.length) {
      alert(
        "Early Access paper analysis is a NPeek Pro feature. " +
          blockedEarly.length +
          " Early Access paper(s) were not fetched.",
      );
    }
    const selected = selectedAll.filter(
      (t) => isPro() || availability(t) !== "EARLY ACCESS",
    );
    if (!selected.length) {
      alert("Select at least one attended and submitted test.");
      return;
    }
    state.exams = [];
    questionIndexCache = null;
    state.errors = [];
    state.selectedQuestion = null;
    state.questionExam = "";
    state.questionSubject = "all";
    state.questionStatus = "all";
    state.questionSearch = "";
    state.fetching = true;
    state.page = "overview";
    const concurrency = state.settings.concurrency;
    const fetchStarted = performance.now();
    setStatus(
      "Starting fetch · " +
        selected.length +
        " test(s) · " +
        concurrency +
        " parallel jobs",
    );
    addLog(
      "info",
      "New fetch started",
      selected.length + " tests selected; concurrency " + concurrency,
    );
    render();
    try {
      let appearedDone = 0;
      const appearedResults = await mapConcurrent(
        selected,
        concurrency,
        async (test) => {
          try {
            return { test, response: await appeared(test), error: null };
          } catch (error) {
            const message = safeError(error);
            addLog(
              "warn",
              "Could not load results for " + (test.testName || test.id),
              message,
            );
            return { test, response: null, error: message };
          } finally {
            appearedDone++;
            setStatus(
              "Loading attempt lists · " +
                appearedDone +
                "/" +
                selected.length +
                " · " +
                concurrency +
                " parallel",
            );
          }
        },
      );
      const batch = new Map();
      for (const item of appearedResults) {
        if (!item.response) continue;
        for (const row of item.response.rows) {
          if (row.examId == null) continue;
          const key = item.test.__year + ":" + item.test.id + ":" + row.examId;
          if (!batch.has(key))
            batch.set(key, {
              key,
              test: item.test,
              kind: availability(item.test),
              year: item.test.__year,
              appeared: row,
              metadata: item.response.metadata,
              examId: row.examId,
            });
        }
      }
      const uniqueAnalyses = new Map();
      for (const exam of batch.values()) {
        const id = String(exam.examId);
        if (!uniqueAnalyses.has(id)) uniqueAnalyses.set(id, exam);
      }
      const entries = [...uniqueAnalyses.values()];
      let analysisDone = 0;
      const analysed = await mapConcurrent(
        entries,
        concurrency,
        async (exam) => {
          try {
            exam.analysis = await api(
              API + "/GetResultAnalysis/" + encodeURIComponent(exam.examId),
              "GET",
              undefined,
              "Detailed analysis · " + exam.examId,
            );
          } catch (error) {
            exam.error = safeError(error);
          } finally {
            analysisDone++;
            setStatus(
              "Loading detailed analyses · " +
                analysisDone +
                "/" +
                entries.length +
                " · " +
                concurrency +
                " parallel",
            );
          }
          return exam;
        },
      );
      state.exams = analysed;
      const chronological = analysed
        .filter((e) => e.analysis)
        .sort((a, b) => {
          const da = attemptDateInfo(a)?.time ?? 0,
            db = attemptDateInfo(b)?.time ?? 0;
          return da - db;
        });
      const defaultPair = chronological.slice(-2);
      state.compareLeftKey = defaultPair[0]?.key || "";
      state.compareRightKey = defaultPair[1]?.key || "";
      questionIndexCache = null;
      const successes = state.exams.filter((e) => e.analysis).length;
      const failed = state.exams.length - successes;
      const elapsed = ((performance.now() - fetchStarted) / 1000).toFixed(1);
      setStatus(
        "Finished · " +
          successes +
          " analysed · " +
          elapsed +
          "s" +
          (failed ? " · " + failed + " failed" : ""),
      );
      addLog(
        "success",
        "Fetch completed",
        successes +
          " detailed analyses from " +
          selected.length +
          " selected tests · " +
          elapsed +
          "s" +
          (failed ? "; " + failed + " failed" : ""),
      );
    } catch (error) {
      addLog("error", "Fetch stopped", safeError(error));
      setStatus("Fetch error");
    } finally {
      state.fetching = false;
      render();
    }
  }
  function data(exam) {
    return exam.analysis && exam.analysis.data ? exam.analysis.data : {};
  }
  function result(exam) {
    return data(exam).result || {};
  }
  function questions(exam) {
    return Array.isArray(result(exam).questionData)
      ? result(exam).questionData
      : [];
  }
  function qstatus(q) {
    if (yes(q.isRightAns)) return "Correct";
    if (yes(q.isInCorrect)) return "Incorrect";
    if (yes(q.isNotVisited)) return "Never visited";
    if (yes(q.isUnAttempted) || !String(q.studentAns ?? "").trim())
      return "Visited & skipped";
    return "Other";
  }
  function allQuestions() {
    if (!questionIndexCache)
      questionIndexCache = state.exams
        .filter((e) => e.analysis)
        .flatMap((e) =>
          questions(e).map((q, i) => ({
            exam: e,
            question: q,
            index: i,
            key: e.key + ":" + i,
          })),
        );
    return questionIndexCache;
  }
  function examsWithQuestions() {
    return state.exams.filter((e) => e.analysis && questions(e).length > 0);
  }
  function answerLabel(v) {
    if (v === undefined || v === null || String(v).trim() === "")
      return "Blank / not recorded";
    if (Array.isArray(v)) return v.map(String).join(", ");
    if (typeof v === "object")
      return String(v.label ?? v.text ?? v.value ?? "Recorded answer");
    return String(v);
  }
  function questionContent(q) {
    for (const key of [
      "questionText",
      "questionStatement",
      "questionDescription",
      "questionContent",
      "question",
      "stem",
    ]) {
      if (typeof q[key] === "string" && q[key].trim()) return q[key].trim();
    }
    return "";
  }
  function questionImage(q) {
    for (const key of [
      "questionImage",
      "questionImageUrl",
      "imageUrl",
      "questionImg",
    ]) {
      if (typeof q[key] === "string" && /^https:\/\//i.test(q[key]))
        return q[key];
    }
    return "";
  }
  function optionEntries(q) {
    if (Array.isArray(q.options)) {
      return q.options.map((option, index) => ({
        label:
          (option && (option.label || option.key || option.option)) ||
          String.fromCharCode(65 + index),
        text: option
          ? (option.text ??
            option.value ??
            option.content ??
            option.optionText ??
            option)
          : option,
        correct: !!(
          option &&
          (yes(option.isCorrect) || yes(option.isRightAns))
        ),
      }));
    }
    const out = [];
    for (const letter of ["A", "B", "C", "D", "E", "F"]) {
      const v = q["option" + letter] ?? q["Option" + letter];
      if (v !== undefined && v !== null && String(v).trim()) {
        out.push({ label: letter, text: v, correct: false });
      }
    }
    return out;
  }
  function fmtSeconds(v) {
    const s = Number(v);
    if (!Number.isFinite(s)) return "—";
    if (s < 60) return s.toFixed(1) + " sec";
    return Math.floor(s / 60) + "m " + Math.round(s % 60) + "s";
  }
  function statusPill(s) {
    const css =
      s === "Correct"
        ? "good"
        : s === "Incorrect"
          ? "bad"
          : s === "Visited & skipped"
            ? "skip"
            : s === "Never visited"
              ? "never"
              : "";
    return `<span class="pill ${css}">${esc(s)}</span>`;
  }
  function examBadge(exam) {
    return exam.kind === "EARLY ACCESS"
      ? '<span class="pill early">EARLY ACCESS</span>'
      : '<span class="pill published">PUBLISHED</span>';
  }
  function head(title, subtitle) {
    return ` <div class="pagehead"> <div> <h2>${title}</h2><p>${subtitle}</p></div></div>`;
  }
  function isPro() {
    return state.licenceType === "pro";
  }
  function proAlert(feature) {
    alert(
      feature +
        " is a NPeek Pro feature. Upgrade your access key to Pro to unlock it.",
    );
  }
  function proGate(feature) {
    if (isPro()) return true;
    proAlert(feature);
    return false;
  }
  function updateTierBadge() {
    const el = document.getElementById("npeek-tier-badge");
    if (el) {
      el.textContent = isPro() ? "PRO" : "REGULAR";
      el.className = "tier-badge " + (isPro() ? "pro" : "regular");
      el.hidden = false;
    }
    const proTab = document.querySelector('nav button[data-page="pro"]');
    if (proTab) {
      proTab.hidden = isPro();
      proTab.setAttribute("aria-hidden", isPro() ? "true" : "false");
    }
    if (isPro() && state.page === "pro") state.page = "tests";
    if (!isPro() && ["graphs", "compare", "downloads"].includes(state.page))
      state.page = "pro";
    ["graphs", "compare", "downloads"].forEach((page) => {
      const b = document.querySelector('nav button[data-page="' + page + '"]');
      if (!b) return;
      const old = b.querySelector(".pro-lock");
      if (old) old.remove();
      b.classList.toggle("pro-locked", !isPro());
      if (!isPro()) {
        const tag = document.createElement("span");
        tag.className = "pro-lock";
        tag.textContent = "✦ PRO";
        b.appendChild(tag);
      }
    });
    const early = document.querySelectorAll(".pill.early");
    early.forEach((p) => {
      const row = p.closest("tr");
      if (row) row.classList.toggle("pro-locked", !isPro());
    });
  }
  function renderProEdition() {
    if (isPro()) {
      state.page = "tests";
      renderTests();
      return;
    }
    const benefits = [
      {
        n: "01",
        tag: "QUESTION INSIGHT",
        title: "Per-question timing",
        desc: "Understand how long each question took, so you can spot where time is being spent and where your approach can improve.",
        icon: "◷",
        tone: "blue",
        bullets: [
          "Question-level time analysis",
          "Spot slow questions and pacing patterns",
        ],
      },
      {
        n: "02",
        tag: "EARLY ACCESS",
        title: "Analyse papers earlier",
        desc: "Work through eligible Early Access papers and review your performance before the paper becomes generally available.",
        icon: "✦",
        tone: "violet",
        bullets: [
          "Early Access paper analysis",
          "Review answers and subject-level outcomes",
        ],
      },
      {
        n: "03",
        tag: "LONG-TERM VIEW",
        title: "Performance graphs",
        desc: "See how performance changes across attempts with interactive, date-ordered trends and precise point details.",
        icon: "⌁",
        tone: "cyan",
        bullets: [
          "Marks and percentage trends",
          "Overall, batch and city rank history",
        ],
      },
      {
        n: "04",
        tag: "SIDE-BY-SIDE",
        title: "Detailed test comparison",
        desc: "Compare two attempts in one organised view to understand what improved, what slipped and where the difference came from.",
        icon: "⇄",
        tone: "amber",
        bullets: [
          "Automatic latest-attempt selection",
          "Subject, rank and outcome breakdowns",
        ],
      },
      {
        n: "05",
        tag: "TAKE YOUR DATA",
        title: "Downloads and exports",
        desc: "Keep a copy of your workbench data for your own records, offline review or further analysis.",
        icon: "↧",
        tone: "green",
        bullets: ["Question and attempt exports", "Complete workspace archive"],
      },
    ];
    main.innerHTML =
      head("Pro edition", "A more complete view of your NTSC performance.") +
      `<div class="pro-page">
  <section class="pro-hero">
   <div class="pro-hero-copy">
    <div class="pro-eyebrow"><span>✦</span> NPEEK PRO <i>THE FULL TOOLKIT</i></div>
    <h2>Go beyond the score.<br><em>Understand every attempt.</em></h2>
    <p class="pro-hero-description">Unlock deeper analysis across your questions, papers and progress. NPeek Pro brings the advanced tools together in one focused workspace.</p>
    <div class="pro-hero-actions"><button class="action pro-cta" id="npeek-upgrade-key">Enter a Pro access key <span>→</span></button><span class="pro-hero-note">Your existing NTSC sign-in stays the same.</span></div>
   </div>
   <div class="pro-hero-visual" aria-hidden="true">
    <div class="pro-orbit pro-orbit-one"></div><div class="pro-orbit pro-orbit-two"></div>
    <div class="pro-visual-center"><span>✦</span><strong>NPeek</strong><small>PRO ANALYTICS</small></div>
    <div class="pro-float-card pro-float-top"><span>PERFORMANCE</span><strong>↗</strong><small>Progress over time</small></div>
    <div class="pro-float-card pro-float-bottom"><span>COMPARISON</span><strong>A <b>vs</b> B</strong><small>Every detail, side by side</small></div>
    <div class="pro-spark pro-spark-a">✧</div><div class="pro-spark pro-spark-b">✦</div>
   </div>
   <div class="pro-hero-footer"><span><b>05</b> advanced capabilities</span><span><b>01</b> unified workspace</span><span><b>∞</b> keep building on your history</span></div>
  </section>

  <section class="pro-benefits-section">
   <div class="pro-section-heading"><div><span class="pro-section-kicker">WHAT UNLOCKS</span><h3>Everything in Pro, clearly organised.</h3><p>Five tools designed to help you see more than a marksheet.</p></div><span class="pro-section-count">05 <small>FEATURES</small></span></div>
   <div class="pro-benefit-grid">${benefits.map((item) => `<article class="pro-benefit-card pro-tone-${item.tone}"><div class="pro-benefit-top"><span class="pro-benefit-icon">${item.icon}</span><span class="pro-benefit-number">${item.n}</span></div><span class="pro-benefit-tag">${item.tag}</span><h4>${item.title}</h4><p>${item.desc}</p><ul>${item.bullets.map((b) => `<li><span>✓</span>${b}</li>`).join("")}</ul><div class="pro-card-glow"></div></article>`).join("")}</div>
  </section>

  <section class="pro-upgrade-strip"><div class="pro-upgrade-symbol">✦</div><div class="pro-upgrade-copy"><span class="pro-section-kicker">READY WHEN YOU ARE</span><h3>Make the most of every attempt.</h3><p>Have a Pro key from your NPeek administrator? Switch this Chrome profile to Pro in a few seconds.</p></div><button class="action pro-cta pro-cta-secondary" id="npeek-change-key">Switch to Pro <span>→</span></button></section>
  <p class="pro-page-footnote">NPeek Pro unlocks features within the same extension. No separate installation is required.</p>
 </div>`;
    const changeKey = async () => {
      const ok = window.confirm(
        "Replace the access key saved in this Chrome profile? You will need your new Pro key to continue.",
      );
      if (!ok) return;
      try {
        await chrome.storage.local.remove([
          "npeekLicenseKey",
          "npeekLicenseValidatedAt",
          "npeekLicenseTier",
          "npeekLicenseExpiresAt",
          "npeekLicenseIdentityKey",
        ]);
      } catch {}
      location.reload();
    };
    document
      .getElementById("npeek-upgrade-key")
      ?.addEventListener("click", changeKey);
    document
      .getElementById("npeek-change-key")
      ?.addEventListener("click", changeKey);
  }
  function render() {
    updateTierBadge();
    $$("nav button").forEach((b) => {
      b.classList.toggle("active", b.dataset.page === state.page);
    });
    if (state.page === "tests") renderTests();
    if (state.page === "overview") renderOverview();
    if (state.page === "questions") renderQuestions();
    if (state.page === "graphs") {
      if (proGate("Performance graphs")) {
        renderGraphs();
      } else {
        state.page = "pro";
        renderProEdition();
      }
    }
    if (state.page === "compare") {
      if (proGate("Test comparison")) {
        renderCompare();
      } else {
        state.page = "pro";
        renderProEdition();
      }
    }
    if (state.page === "downloads") {
      if (proGate("Downloads")) {
        renderDownloads();
      } else {
        state.page = "pro";
        renderProEdition();
      }
    }
    if (state.page === "settings") renderSettings();
    if (state.page === "pro") renderProEdition();
  }
  function renderTests() {
    const counts = {
      all: state.tests.length,
      published: state.tests.filter((t) => availability(t) === "PUBLISHED")
        .length,
      early: state.tests.filter((t) => availability(t) === "EARLY ACCESS")
        .length,
      notAttended: state.tests.filter((t) => availability(t) === "NOT ATTENDED")
        .length,
      notSubmitted: state.tests.filter(
        (t) => availability(t) === "NOT SUBMITTED",
      ).length,
      fetchable: state.tests.filter(fetchable).length,
    };
    main.innerHTML =
      head(
        "All tests",
        "Browse published and Early Access tests, then select attempts to analyse.",
      ) +
      `<section class="panel"><div class="row"><label>Academic years<input class="field"id="years"value="${esc(state.years)}"placeholder="2026, 2025"style="width:145px"></label><label>Page size<input class="field"id="pageSize"type="number"min="1"max="100"value="${state.settings.pageSize}"style="width:75px"></label><button class="action"id="loadCatalogue">Load catalogue</button></div><div class="gridcards"><div class="metric"><strong>${counts.all}</strong><span>All tests</span></div><div class="metric"><strong>${counts.published}</strong><span>Published</span></div><div class="metric"><strong>${counts.early}</strong><span>Early Access</span></div><div class="metric"><strong>${counts.notAttended}</strong><span>Not attended</span></div><div class="metric"><strong>${counts.notSubmitted}</strong><span>Not submitted</span></div><div class="metric"><strong>${counts.fetchable}</strong><span>Fetchable</span></div></div><div class="row"><button class="action secondary"id="selectAll">Select all fetchable</button><button class="action secondary"id="clearSelection">Clear selection</button><button class="action"id="fetchSelected">Fetch selected</button><span class="muted"id="selectedCount">${state.selected.size} selected</span></div></section><section class="panel"><div class="row"><input class="field"id="testSearch"placeholder="Search tests"style="min-width:210px;flex:1"><select class="field"id="availabilityFilter"><option value="all">All availability</option><option value="PUBLISHED">Published</option><option value="EARLY ACCESS">Early Access</option><option value="NOT ATTENDED">Not attended</option><option value="NOT SUBMITTED">Not submitted</option><option value="PUBLICATION UNKNOWN">Publication unknown</option><option value="STATUS UNAVAILABLE">Status unavailable</option></select></div><div id="testsTable"class="tablewrap"style="margin-top:13px"></div></section>`;
    $("#years").onchange = (e) => (state.years = e.target.value);
    $("#pageSize").onchange = (e) => {
      state.settings.pageSize = clamp(
        e.target.value,
        1,
        100,
        DEFAULTS.pageSize,
      );
      persistSettings();
    };
    $("#loadCatalogue").onclick = loadCatalogue;
    $("#selectAll").onclick = () => {
      state.tests
        .filter(fetchable)
        .forEach((t) => state.selected.add(testKey(t)));
      drawTests();
    };
    $("#clearSelection").onclick = () => {
      state.selected.clear();
      drawTests();
    };
    $("#fetchSelected").onclick = fetchSelected;
    $("#testSearch").oninput = drawTests;
    $("#availabilityFilter").onchange = drawTests;
    drawTests();
  }
  function visibleTests() {
    const search = ($("#testSearch")?.value || "").toLowerCase();
    const filter = $("#availabilityFilter")?.value || "all";
    return state.tests.filter((t) => {
      const fields = [t.testName];
      const text = fields.join(" ").toLowerCase();
      return (
        text.includes(search) &&
        (filter === "all" || availability(t) === filter)
      );
    });
  }
  function drawTests() {
    const box = $("#testsTable");
    if (!box) return;
    const rows = sortRows(visibleTests(), "tests", {
      name: (t) => t.testName,
      availability: (t) => availabilityRank(t),
      year: (t) => t.__year,
      id: (t) => t.id,
      paper: (t) => t.testPaperId,
      date: (t) => t.examDate,
      attended: (t) => (yes(t.isAttendExam) ? 1 : 0),
      submitted: (t) => (yes(t.isSubmitedExam) ? 1 : 0),
    });
    if (!rows.length) {
      box.innerHTML =
        '<div class="empty">No matching tests. Change a filter or load another academic year.</div>';
      $("#selectedCount").textContent = state.selected.size + " selected";
      return;
    }
    box.innerHTML = `<table><thead><tr><th>Select</th>${sortHeader("tests", "name", "Test")}${sortHeader("tests", "availability", "Availability")}${sortHeader("tests", "year", "Year")}${sortHeader("tests", "date", "Date")}${sortHeader("tests", "attended", "Attended")}${sortHeader("tests", "submitted", "Submitted")}</tr></thead><tbody>${rows.map((t) => ` <tr> <td> <input type="checkbox" data-test="${esc(testKey(t))}" ${state.selected.has(testKey(t)) ? "checked" : ""} ${fetchable(t) ? "" : "disabled"}> </td> <td>${esc(t.testName || "Untitled test")}</td> <td>${availabilityBadge(t)}</td> <td>${t.__year}</td> <td>${esc(t.examDate || "—")}</td> <td>${yes(t.isAttendExam) ? "Yes" : "No"}</td> <td>${yes(t.isSubmitedExam) ? "Yes" : "No"}</td> </tr> `).join("")} </tbody> </table> `;
    $$("[data-test]", box).forEach((input) => {
      input.onchange = () => {
        input.checked
          ? state.selected.add(input.dataset.test)
          : state.selected.delete(input.dataset.test);
        $("#selectedCount").textContent = state.selected.size + " selected";
      };
    });
    bindSorting("tests", drawTests);
    $("#selectedCount").textContent = state.selected.size + " selected";
  }
  function subjectStats() {
    const map = new Map();
    for (const item of allQuestions()) {
      const q = item.question;
      const name = q.subjectName || "Unknown subject";
      if (!map.has(name)) {
        map.set(name, {
          name,
          questions: 0,
          correct: 0,
          incorrect: 0,
          skipped: 0,
          marks: 0,
        });
      }
      const s = map.get(name);
      s.questions++;
      if (yes(q.isRightAns)) s.correct++;
      else if (yes(q.isInCorrect)) s.incorrect++;
      else if (qstatus(q) === "Visited & skipped") s.skipped++;
      s.marks += Number(q.marks) || 0;
    }
    return [...map.values()].map((s) => ({
      ...s,
      accuracy:
        s.correct + s.incorrect
          ? (s.correct / (s.correct + s.incorrect)) * 100
          : 0,
      averageTime: null,
    }));
  }
  function renderOverview() {
    const entries = state.exams.filter((e) => e.analysis);
    if (!entries.length) {
      main.innerHTML =
        head("Overview", "Summary of your latest attempts.") +
        '<div class="empty">No attempts loaded. Select tests and fetch results from All tests.</div>';
      return;
    }
    const qs = allQuestions().map((x) => x.question);
    const correct = qs.filter((q) => yes(q.isRightAns)).length;
    const incorrect = qs.filter((q) => yes(q.isInCorrect)).length;
    const attempted = correct + incorrect;
    const accuracy = attempted ? (correct / attempted) * 100 : 0;
    const rows = sortRows(entries, "overview", {
      type: (e) => e.kind,
      name: (e) => data(e).testName || e.test.testName,
      date: (e) => data(e).attemptDate || e.appeared.attemptDate,
      marks: (e) => result(e).totalMarks,
      maxMarks: (e) =>
        result(e).totalSubjectMarks ?? e.metadata.totalSubjectMarks,
      percentage: (e) => result(e).percentage,
      rank: (e) => data(e).rank,
      batchRank: (e) => data(e).batchRank,
      cityRank: (e) => data(e).cityRank,
      questions: (e) => questions(e).length,
      attemptId: (e) => e.examId,
    });
    const subjectRows = sortRows(subjectStats(), "subjects", {
      name: (s) => s.name,
      questions: (s) => s.questions,
      correct: (s) => s.correct,
      incorrect: (s) => s.incorrect,
      skipped: (s) => s.skipped,
      marks: (s) => s.marks,
      accuracy: (s) => s.accuracy,
    });
    main.innerHTML =
      head("Overview", "Performance summary for the latest fetch.") +
      ` <div class="gridcards"> <div class="metric"><strong>${entries.length}</strong><span>Attempts loaded</span></div><div class="metric"><strong>${qs.length}</strong><span>Question records</span></div><div class="metric"><strong>${correct}</strong><span>Correct</span></div><div class="metric"><strong>${incorrect}</strong><span>Incorrect</span></div><div class="metric"><strong>${accuracy.toFixed(1)}%</strong><span>Question accuracy</span></div></div><section class="panel"><h3>Attempt history &amp; trends</h3><div class="tablewrap"><table><thead><tr>${sortHeader("overview", "type", "Type")}${sortHeader("overview", "name", "Exam")}${sortHeader("overview", "date", "Attempt date")}${sortHeader("overview", "marks", "Marks")}${sortHeader("overview", "maxMarks", "Out of")}${sortHeader("overview", "percentage", "%")}${sortHeader("overview", "rank", "Rank")}${sortHeader("overview", "batchRank", "Batch rank")}${sortHeader("overview", "cityRank", "City rank")}${sortHeader("overview", "questions", "Questions")}<th>View</th></tr></thead><tbody>${rows.map((e) => ` <tr> <td>${examBadge(e)}</td><td>${esc(data(e).testName || e.test.testName)}</td><td>${esc(data(e).attemptDate || e.appeared.attemptDate || "—")}</td><td>${esc(result(e).totalMarks ?? "—")}</td><td>${esc(result(e).totalSubjectMarks ?? e.metadata.totalSubjectMarks ?? "—")}</td><td>${esc(result(e).percentage ?? "—")}</td><td>${esc(data(e).rank ?? "—")}</td><td>${esc(data(e).batchRank ?? "—")}</td><td>${esc(data(e).cityRank ?? "—")}</td><td>${questions(e).length}</td><td>${questions(e).length ? `<button class="action secondary" data-open="${esc(e.key)}">Questions</button>` : "—"}</td> </tr> `).join("")} </tbody> </table></div> </section> <section class="panel"> <h3>Subject performance</h3> <div class="tablewrap"><table> <thead><tr> ${sortHeader("subjects", "name", "Subject")} ${sortHeader("subjects", "questions", "Questions")} ${sortHeader("subjects", "correct", "Correct")} ${sortHeader("subjects", "incorrect", "Incorrect")} ${sortHeader("subjects", "skipped", "Skipped")} ${sortHeader("subjects", "marks", "Marks")} ${sortHeader("subjects", "accuracy", "Accuracy")}  </tr></thead> <tbody> ${subjectRows.map((s) => ` <tr> <td>${esc(s.name)}</td> <td>${s.questions}</td> <td>${s.correct}</td> <td>${s.incorrect}</td> <td>${s.skipped}</td> <td>${s.marks.toFixed(2)}</td> <td>${s.accuracy.toFixed(1)}%</td>  </tr> `).join("")} </tbody> </table></div> </section> `;
    bindSorting("overview", renderOverview);
    bindSorting("subjects", renderOverview);
    $$("[data-open]").forEach((button) => {
      button.onclick = () => {
        state.questionExam = button.dataset.open;
        state.page = "questions";
        render();
      };
    });
  }
  function filteredQuestions() {
    return allQuestions().filter((item) => {
      const q = item.question;
      const subject = q.subjectName || "Unknown subject";
      const fields = [
        item.exam.test.testName,
        q.questionNo,
        q.subjectName,
        q.studentAns,
        q.rightAns,
        questionContent(q),
      ];
      const text = fields.join(" ").toLowerCase();
      return (
        item.exam.key === state.questionExam &&
        (state.questionSubject === "all" ||
          subject === state.questionSubject) &&
        (state.questionStatus === "all" ||
          qstatus(q) === state.questionStatus) &&
        (!state.questionSearch ||
          text.includes(state.questionSearch.toLowerCase()))
      );
    });
  }
  function renderQuestions() {
    const valid = examsWithQuestions();
    if (!valid.length) {
      main.innerHTML =
        head(
          "Question explorer",
          "Inspect questions, answers and official solutions.",
        ) +
        '<div class="empty">No question data is available in the latest fetch.</div>';
      return;
    }
    const subjects = [
      ...new Set(
        allQuestions().map((x) => x.question.subjectName || "Unknown subject"),
      ),
    ].sort();
    if (!valid.some((e) => e.key === state.questionExam)) {
      state.questionExam = valid[0].key;
    }
    main.innerHTML =
      head(
        "Question explorer",
        "Choose a question from the palette to inspect it.",
      ) +
      ` <section class="panel"> <div class="question-filters"> <select class="field" id="qe"> ${valid.map((e) => ` <option value="${esc(e.key)}"> ${esc(e.test.testName)} ${e.kind === "EARLY ACCESS" ? "· EARLY ACCESS" : ""} </option> `).join("")} </select> <select class="field" id="qsubject"> <option value="all">All subjects</option> ${subjects.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("")} </select> <select class="field" id="qstatus"> <option value="all">All statuses</option> <option>Correct</option> <option>Incorrect</option> <option>Visited & skipped</option> <option>Never visited</option> <option>Other</option> </select> <input class="field" id="qsearch" placeholder="Search questions or answers" style="flex:1;min-width:190px"> </div> </section> <div class="question-workspace"> <section class="panel palette-panel"><div id="questionPalette"></div></section> <section class="panel question-card" id="questionDetail"><div class="empty">Choose a question.</div></section> </div> `;
    $("#qe").value = state.questionExam;
    $("#qsubject").value = state.questionSubject;
    $("#qstatus").value = state.questionStatus;
    $("#qsearch").value = state.questionSearch;
    $("#qe").onchange = (e) => {
      state.questionExam = e.target.value;
      drawQuestions();
    };
    $("#qsubject").onchange = (e) => {
      state.questionSubject = e.target.value;
      drawQuestions();
    };
    $("#qstatus").onchange = (e) => {
      state.questionStatus = e.target.value;
      drawQuestions();
    };
    $("#qsearch").oninput = (e) => {
      state.questionSearch = e.target.value;
      drawQuestions();
    };
    drawQuestions();
  }
  function drawQuestions() {
    const palette = $("#questionPalette");
    if (!palette) return;
    const rows = filteredQuestions();
    const counts = {
      Correct: 0,
      Incorrect: 0,
      "Visited & skipped": 0,
      "Never visited": 0,
      Other: 0,
    };
    const groups = new Map();
    for (const item of rows) {
      const status = qstatus(item.question);
      counts[status] = (counts[status] || 0) + 1;
      const subject = item.question.subjectName || "Unknown subject";
      if (!groups.has(subject)) groups.set(subject, []);
      groups.get(subject).push(item);
    }
    const groupMarkup = [...groups]
      .map(
        ([subject, items]) =>
          `<div class="palette-group"><div class="palette-group-title">${esc(subject)} · ${items.length}</div><div class="palette-grid">${items
            .map((item) => {
              const status = qstatus(item.question);
              const css =
                status === "Correct"
                  ? "correct"
                  : status === "Incorrect"
                    ? "incorrect"
                    : status === "Visited & skipped"
                      ? "skipped"
                      : status === "Never visited"
                        ? "never"
                        : "other";
              const selected = state.selectedQuestion === item.key;
              const number = item.question.questionNo ?? item.index + 1;
              return `<button type="button" class="qbtn ${css}${selected ? " selected" : ""}" data-qkey="${esc(item.key)}" title="${esc(status)}" aria-label="Question ${esc(number)}: ${esc(status)}" aria-pressed="${selected}">${esc(number)}</button>`;
            })
            .join("")}</div></div>`,
      )
      .join("");
    palette.innerHTML = `<div class="palette-head"><strong>Question palette</strong><span class="muted">${rows.length} questions</span></div><div class="palette-counts"><span class="pill good">${counts.Correct} correct</span><span class="pill bad">${counts.Incorrect} incorrect</span><span class="pill skip">${counts["Visited & skipped"]} skipped</span><span class="pill never">${counts["Never visited"]} unvisited</span>${counts.Other ? `<span class="pill neutral">${counts.Other} other</span>` : ""}</div>${groupMarkup || '<div class="empty">No questions match your filters.</div>'}`;
    palette.onclick = (event) => {
      const button = event.target.closest("[data-qkey]");
      if (button && palette.contains(button)) showQuestion(button.dataset.qkey);
    };
    if (!rows.length) {
      $("#questionDetail").innerHTML =
        '<div class="empty">Change a filter to see questions.</div>';
      return;
    }
    const chosen =
      rows.find((x) => x.key === state.selectedQuestion) || rows[0];
    state.selectedQuestion = chosen.key;
    showQuestion(chosen.key);
  }
  function showQuestion(key) {
    const rows = filteredQuestions();
    const item =
      rows.find((x) => x.key === key) ||
      allQuestions().find((x) => x.key === key);
    if (!item) return;
    state.selectedQuestion = key;
    const q = item.question;
    const index = rows.findIndex((x) => x.key === key);
    const prev = index > 0 ? rows[index - 1] : null;
    const next = index >= 0 && index < rows.length - 1 ? rows[index + 1] : null;
    const content = questionContent(q);
    const image = questionImage(q);
    const options = optionEntries(q);
    const solution =
      typeof q.solutionImage === "string" &&
      /^https:\/\//i.test(q.solutionImage)
        ? q.solutionImage
        : "";
    $("#questionDetail").innerHTML =
      `<div class="question-top"><div><h3>Question ${esc(q.questionNo ?? item.index + 1)}</h3><div class="muted">${esc(item.exam.test.testName)} · ${esc(q.subjectName || "Unknown subject")}</div></div><div class="row">${statusPill(qstatus(q))}</div></div><div class="row spaced"><span class="muted">Question ${index >= 0 ? index + 1 : "—"}of ${rows.length}</span><div class="question-nav"><button class="action secondary"id="prevQ"${prev ? "" : "disabled"}>← Previous</button><button class="action secondary"id="nextQ"${next ? "" : "disabled"}>Next →</button></div></div>${content ? `<div class="detail-section"><h4>Question</h4><div class="question-content">${esc(content)}</div></div>` : ""} ${image ? `<img class="question-image" src="${esc(image)}" alt="Question image" loading="lazy">` : ""} ${options.length ? ` <div class="detail-section"><h4>Options</h4><div class="option-list"> ${options.map((o) => ` <div class="option-item ${o.correct ? "correct-option" : ""}"> <strong>${esc(o.label)}.</strong> ${esc(answerLabel(o.text))} </div> `).join("")} </div></div> ` : ""} <div class="answer-grid"> <div class="answer-box"><div class="k">Your answer</div><div class="v">${esc(answerLabel(q.studentAns))}</div></div> <div class="answer-box"><div class="k">Correct answer</div><div class="v">${esc(answerLabel(q.rightAns))}</div></div> <div class="answer-box"><div class="k">Additional accepted answer</div><div class="v">${esc(answerLabel(q.additionalRightAns))}</div></div> <div class="answer-box"><div class="k">Marks awarded</div><div class="v">${esc(q.marks ?? "—")}</div></div> </div> <div class="detail-section"> <h4>Official solution</h4> ${solution ? `<a class="link" href="${esc(solution)}" target="_blank" rel="noopener">Open official solution ↗</a><img class="question-image" src="${esc(solution)}" alt="Official solution" loading="lazy">` : '<p class="muted">No solution image was returned.</p>'}</div>`;
    $("#prevQ").onclick = () => prev && showQuestion(prev.key);
    $("#nextQ").onclick = () => next && showQuestion(next.key);
    $$("[data-qkey]").forEach((b) => {
      const selected = b.dataset.qkey === key;
      b.classList.toggle("selected", selected);
      b.setAttribute("aria-pressed", String(selected));
    });
  }
  function attemptLabel(exam) {
    const name = data(exam).testName || exam.test.testName || "Exam";
    const date =
      data(exam).attemptDate ||
      exam.appeared.attemptDate ||
      exam.test.examDate ||
      "";
    return name + (date ? " · " + date : "");
  }
  function attemptPercentage(exam) {
    const direct = numericOrNull(result(exam).percentage);
    if (direct !== null) return clamp(direct, 0, 100, 0);
    const marks = numericOrNull(result(exam).totalMarks);
    const total = numericOrNull(
      result(exam).totalSubjectMarks ?? exam.metadata?.totalSubjectMarks,
    );
    return marks !== null && total !== null && total > 0
      ? clamp((marks / total) * 100, 0, 100, 0)
      : null;
  }
  function questionCounts(items) {
    const counts = {
      correct: 0,
      incorrect: 0,
      skipped: 0,
      unvisited: 0,
      other: 0,
    };
    for (const item of items) {
      const status = qstatus(item);
      if (status === "Correct") counts.correct++;
      else if (status === "Incorrect") counts.incorrect++;
      else if (status === "Visited & skipped") counts.skipped++;
      else if (status === "Never visited") counts.unvisited++;
      else counts.other++;
    }
    return counts;
  }
  function attemptDateInfo(exam) {
    const candidates = [
      data(exam).attemptDate,
      exam.appeared?.attemptDate,
      exam.test?.examDate,
    ];
    for (const candidate of candidates) {
      if (
        candidate === undefined ||
        candidate === null ||
        String(candidate).trim() === ""
      )
        continue;
      const time = parseSortableDate(candidate);
      if (time !== null) {
        return {
          time,
          raw: String(candidate),
          label: new Date(time).toLocaleDateString(undefined, {
            day: "numeric",
            month: "short",
            year: "2-digit",
          }),
        };
      }
    }
    return null;
  }
  function attemptTimeline(entries) {
    return entries
      .map((exam) => ({
        exam,
        date: attemptDateInfo(exam),
        name: attemptLabel(exam),
      }))
      .filter((x) => x.date !== null)
      .sort((a, b) => a.date.time - b.date.time);
  }
  function chartNumber(value, key) {
    if (value === null || value === undefined || !Number.isFinite(value))
      return "—";
    if (key === "percentage" || key === "subjectAccuracy")
      return value.toFixed(1) + "%";
    if (key === "marks" || key === "subjectMarks") return value.toFixed(2);
    if (key === "rank" || key === "batchRank" || key === "cityRank")
      return Math.round(value).toLocaleString();
    return value.toFixed(1);
  }
  function historicalLineSvg(
    points,
    key,
    lowerBetter = false,
    color = "#75a9ff",
  ) {
    if (!points.length) return "";
    const W = 780,
      H = 250,
      left = 66,
      right = 20,
      top = 20,
      bottom = 44;
    const plotW = W - left - right,
      plotH = H - top - bottom;
    const values = points.map((p) => p.value);
    const min = Math.min(...values),
      max = Math.max(...values);
    const rawRange = max - min;
    const pad =
      rawRange === 0 ? Math.max(Math.abs(max) * 0.12, 1) : rawRange * 0.14;
    const low = min - pad,
      high = max + pad,
      span = high - low || 1;
    const x = (i) =>
      points.length === 1
        ? left + plotW / 2
        : left + (i * plotW) / (points.length - 1);
    const y = (v) =>
      lowerBetter
        ? top + ((v - low) / span) * plotH
        : top + ((high - v) / span) * plotH;
    const path = points
      .map(
        (p, i) =>
          (i ? "L" : "M") + x(i).toFixed(1) + "," + y(p.value).toFixed(1),
      )
      .join(" ");
    const grid = Array.from({ length: 5 }, (_, i) => {
      const ratio = i / 4,
        v = lowerBetter ? low + span * ratio : high - span * ratio,
        yy = top + plotH * ratio;
      return `<line class="timeline-grid" x1="${left}" y1="${yy}" x2="${W - right}" y2="${yy}"/><text class="timeline-axis" x="${left - 10}" y="${yy + 4}" text-anchor="end">${chartNumber(v, key)}</text>`;
    }).join("");
    const step = Math.max(1, Math.ceil(points.length / 6));
    const dates = points
      .map((p, i) => ({ p, i }))
      .filter((x) => x.i % step === 0 || x.i === points.length - 1)
      .map(
        ({ p, i }) =>
          `<text class="timeline-axis" x="${x(i)}" y="${H - 13}" text-anchor="middle">${esc(p.date.label)}</text>`,
      )
      .join("");
    const dots = points
      .map((p, i) => {
        const detail = `${p.name} · ${p.date.label} · ${chartNumber(p.value, key)}`;
        return `<g class="chart-point" data-chart-point="1" data-chart-detail="${esc(detail)}" tabindex="0" role="button" aria-label="${esc(detail)}"><circle class="chart-hit" cx="${x(i)}" cy="${y(p.value)}" r="11"/><circle class="timeline-dot" cx="${x(i)}" cy="${y(p.value)}" r="5" fill="${color}"/><title>${esc(detail)}</title></g>`;
      })
      .join("");
    return `<svg class="timeline-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(key)} history by test date">${grid}<path d="${path}" fill="none" stroke="${color}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>${dots}${dates}</svg>`;
  }
  function historicalMultiLineSvg(timeline, series, key) {
    const all = series.flatMap((s) =>
      s.points
        .filter((p) => p.value !== null && Number.isFinite(p.value))
        .map((p) => p.value),
    );
    if (!all.length) return "";
    const W = 900,
      H = 300,
      left = 72,
      right = 24,
      top = 22,
      bottom = 52,
      plotW = W - left - right,
      plotH = H - top - bottom;
    const min = Math.min(...all),
      max = Math.max(...all),
      pad = max - min || Math.max(Math.abs(max) * 0.12, 1),
      low = min - pad * 0.12,
      high = max + pad * 0.12,
      span = high - low || 1;
    const count = Math.max(1, timeline.length),
      x = (i) =>
        count === 1 ? left + plotW / 2 : left + (i * plotW) / (count - 1),
      y = (v) => top + ((high - v) / span) * plotH;
    const grid = Array.from({ length: 5 }, (_, i) => {
      const v = high - (span * i) / 4,
        yy = top + (plotH * i) / 4;
      return `<line class="timeline-grid" x1="${left}" y1="${yy}" x2="${W - right}" y2="${yy}"/><text class="timeline-axis" x="${left - 10}" y="${yy + 4}" text-anchor="end">${chartNumber(v, key)}</text>`;
    }).join("");
    const step = Math.max(1, Math.ceil(timeline.length / 7));
    const dates = timeline
      .map((p, i) => ({ p, i }))
      .filter((x) => x.i % step === 0 || x.i === timeline.length - 1)
      .map(
        ({ p, i }) =>
          `<text class="timeline-axis" x="${x(i)}" y="${H - 16}" text-anchor="middle">${esc(p.date.label)}</text>`,
      )
      .join("");
    const paths = series
      .map((s) => {
        const valid = s.points.filter(
          (p) => p.value !== null && Number.isFinite(p.value),
        );
        if (!valid.length) return "";
        const path = valid
          .map(
            (p, i) =>
              (i ? "L" : "M") +
              x(p.index).toFixed(1) +
              "," +
              y(p.value).toFixed(1),
          )
          .join(" ");
        const dots = valid
          .map((p) => {
            const display = chartNumber(p.value, key),
              detail = `${s.name} · ${p.name} · ${p.date.label} · ${display}`;
            return `<g class="chart-point" data-chart-point="1" data-chart-detail="${esc(detail)}" tabindex="0" role="button" aria-label="${esc(detail)}"><circle class="chart-hit" cx="${x(p.index)}" cy="${y(p.value)}" r="11"/><circle class="timeline-dot" cx="${x(p.index)}" cy="${y(p.value)}" r="4.7" fill="${s.color}"/><title>${esc(detail)}</title></g>`;
          })
          .join("");
        return `<path d="${path}" fill="none" stroke="${s.color}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>${dots}`;
      })
      .join("");
    return `<svg class="timeline-svg multi-timeline-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(key)} by subject">${grid}${paths}${dates}</svg>`;
  }
  function bindChartPointDetails() {
    document.querySelectorAll(".historical-chart-wrap").forEach((wrap) => {
      const detail = wrap.querySelector(".chart-point-detail");
      if (!detail) return;
      let pinned = null;
      const activate = (node, pin) => {
        detail.textContent = node.dataset.chartDetail || "Selected data point";
        if (pin) {
          if (pinned && pinned !== node)
            pinned.classList.remove("chart-point-selected");
          pinned = node;
          node.classList.add("chart-point-selected");
        }
      };
      wrap.querySelectorAll("[data-chart-point]").forEach((node) => {
        node.addEventListener("mouseenter", () => activate(node, false));
        node.addEventListener("focus", () => activate(node, false));
        node.addEventListener("click", () => activate(node, true));
        node.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            activate(node, true);
          }
        });
      });
      wrap.addEventListener("mouseleave", () => {
        detail.textContent = pinned
          ? pinned.dataset.chartDetail || "Selected data point"
          : "Hover, focus or click a data point to inspect its exact value.";
      });
    });
  }
  function historicalChartPanel(
    title,
    description,
    entries,
    key,
    getter,
    lowerBetter = false,
    color = "#75a9ff",
  ) {
    const points = entries
      .map((item) => ({ ...item, value: getter(item.exam) }))
      .filter((p) => p.value !== null && Number.isFinite(p.value));
    const body = points.length
      ? `<div class="historical-chart-wrap"><div class="timeline-chart">${historicalLineSvg(points, key, lowerBetter, color)}</div><div class="chart-point-detail" role="status" aria-live="polite">Hover, focus or click a data point to inspect its exact value.</div></div><div class="timeline-summary"><span>${points.length} dated attempt${points.length === 1 ? "" : "s"}</span><span>${lowerBetter ? "Lower is better" : "Higher is better"}</span></div>`
      : '<div class="empty">NTSC did not return dated values for this metric.</div>';
    const unit =
      key === "percentage" ? "%" : key === "marks" ? "marks" : "rank";
    return `<section class="panel historical-panel"><div class="historical-heading"><h3>${title}</h3><span class="historical-unit">${unit}</span></div><p class="muted historical-description">${description}</p>${body}</section>`;
  }
  function historicalSubjectChartPanel(
    title,
    description,
    timeline,
    series,
    key,
  ) {
    const populated = series.filter((s) =>
      s.points.some((p) => p.value !== null && Number.isFinite(p.value)),
    );
    if (!populated.length)
      return `<section class="panel historical-panel"><div class="historical-heading"><h3>${title}</h3><span class="historical-unit">${key === "subjectAccuracy" ? "%" : "marks"}</span></div><p class="muted historical-description">${description}</p><div class="empty">Subject-level question data is not available for these attempts.</div></section>`;
    const legend = populated
      .map(
        (s) =>
          `<span class="legend-item"><i class="legend-dot" style="background:${s.color}"></i>${esc(s.name)}</span>`,
      )
      .join("");
    return `<section class="panel historical-panel"><div class="historical-heading"><h3>${title}</h3><span class="historical-unit">${key === "subjectAccuracy" ? "accuracy %" : "marks"}</span></div><p class="muted historical-description">${description}</p><div class="historical-chart-wrap"><div class="timeline-chart">${historicalMultiLineSvg(timeline, populated, key)}</div><div class="chart-point-detail" role="status" aria-live="polite">Hover, focus or click a data point to inspect its exact value.</div></div><div class="chart-legend subject-line-legend">${legend}</div><div class="timeline-summary"><span>${populated.length} subject series</span><span>Chronological test date</span></div></section>`;
  }
  function renderGraphs() {
    const entries = state.exams.filter((e) => e.analysis);
    if (!entries.length) {
      main.innerHTML =
        head(
          "Performance graphs",
          "Historical marks, percentages and rank movement ordered by test date.",
        ) +
        '<div class="empty">Fetch at least one attempt to generate graphs.</div>';
      return;
    }
    const timeline = attemptTimeline(entries);
    const questionRows = allQuestions();
    const overall = questionCounts(questionRows.map((x) => x.question));
    const total = questionRows.length || 1;
    const subjects = subjectStats().sort((a, b) => b.accuracy - a.accuracy);
    const latest = timeline.length ? timeline[timeline.length - 1].exam : null;
    const datedNote =
      timeline.length === entries.length
        ? `${timeline.length} attempts ordered by date`
        : `${timeline.length} of ${entries.length} attempts have usable dates; undated attempts are omitted from timelines`;
    const subjectNames = [
      ...new Set(
        timeline.flatMap((item) =>
          subjectStatsForExam(item.exam).map((s) => s.name),
        ),
      ),
    ].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    const subjectPalette = [
      "#75a9ff",
      "#5ee0ae",
      "#c49aff",
      "#f3c765",
      "#ff8994",
      "#66c8d4",
      "#d78bd0",
      "#a8c46a",
      "#e79d63",
      "#8fa9d8",
      "#d5a8ff",
      "#71c7a5",
    ];
    const subjectMarksSeries = subjectNames.map((name, index) => ({
      name,
      color: subjectPalette[index % subjectPalette.length],
      points: timeline.map((item, i) => ({
        index: i,
        exam: item.exam,
        name: item.name,
        date: item.date,
        value:
          subjectStatsForExam(item.exam).find((s) => s.name === name)?.marks ??
          null,
      })),
    }));
    const subjectAccuracySeries = subjectNames.map((name, index) => ({
      name,
      color: subjectPalette[index % subjectPalette.length],
      points: timeline.map((item, i) => ({
        index: i,
        exam: item.exam,
        name: item.name,
        date: item.date,
        value:
          subjectStatsForExam(item.exam).find((s) => s.name === name)
            ?.accuracy ?? null,
      })),
    }));
    const subjectBars = subjects.length
      ? subjects
          .map(
            (x) =>
              `<div class="chart-row"><div class="chart-label"><strong>${esc(x.name)}</strong><span>${x.accuracy.toFixed(1)}% · ${x.correct}/${x.correct + x.incorrect}</span></div><div class="chart-track"><div class="chart-fill ${x.accuracy >= 70 ? "good" : x.accuracy < 40 ? "bad" : "warn"}" style="width:${x.accuracy.toFixed(2)}%"></div></div></div>`,
          )
          .join("")
      : '<div class="empty">Subject question data is not available yet.</div>';
    const historyRows = timeline
      .map((item) => {
        const e = item.exam;
        const marks = numericOrNull(result(e).totalMarks);
        const pct = attemptPercentage(e);
        return `<tr><td>${esc(item.date.label)}</td><td>${esc(item.name)}</td><td>${marks === null ? "—" : marks.toFixed(2)}</td><td>${pct === null ? "—" : pct.toFixed(1) + "%"}</td><td>${esc(data(e).rank ?? "—")}</td><td>${esc(data(e).batchRank ?? "—")}</td><td>${esc(data(e).cityRank ?? "—")}</td></tr>`;
      })
      .join("");
    main.innerHTML =
      head(
        "Performance graphs",
        "Historical marks, percentages, question performance and rank movement by test date.",
      ) +
      `
    <div class="gridcards historical-kpis">
      <div class="metric"><strong>${timeline.length}</strong><span>Dated attempts</span></div>
      <div class="metric"><strong>${latest && attemptPercentage(latest) !== null ? attemptPercentage(latest).toFixed(1) + "%" : "—"}</strong><span>Latest dated percentage</span></div>
      <div class="metric"><strong>${latest && numericOrNull(result(latest).totalMarks) !== null ? numericOrNull(result(latest).totalMarks).toFixed(2) : "—"}</strong><span>Latest dated marks</span></div>
    </div>
    <section class="panel"><h3>Historical progress</h3><p class="muted">${esc(datedNote)}. Each point represents one dated NTSC attempt. Exact values are listed in the historical table below.</p></section>
    ${historicalChartPanel("Marks by test date", "Obtained marks across attempts, in chronological order.", timeline, "marks", (e) => numericOrNull(result(e).totalMarks), false, "#75a9ff")}
    ${historicalChartPanel("Percentage by test date", "Score percentage across attempts. A percentage is used only when NTSC returns one or marks and maximum marks are available.", timeline, "percentage", (e) => attemptPercentage(e), false, "#5ee0ae")}
    ${historicalChartPanel("Overall rank by test date", "Your overall rank over time. The vertical scale is reversed so an improving (smaller) rank moves upward.", timeline, "rank", (e) => numericOrNull(data(e).rank), true, "#c49aff")}
    ${historicalChartPanel("Batch rank by test date", "Your batch rank over time. Lower rank numbers appear higher on the chart.", timeline, "batchRank", (e) => numericOrNull(data(e).batchRank), true, "#f3c765")}
    ${historicalChartPanel("City rank by test date", "Your city rank over time. Lower rank numbers appear higher on the chart.", timeline, "cityRank", (e) => numericOrNull(data(e).cityRank), true, "#ff8994")}
    ${historicalSubjectChartPanel("Subject marks by test date", "Each line tracks the marks earned in one subject across chronological attempts. Hover over or click any node for its exact test, date and marks.", timeline, subjectMarksSeries, "subjectMarks")}
    ${historicalSubjectChartPanel("Subject accuracy by test date", "Each line tracks subject accuracy across attempts. Accuracy uses correct ÷ (correct + incorrect); skipped questions are excluded.", timeline, subjectAccuracySeries, "subjectAccuracy")}
    <section class="panel"><h3>Subject accuracy</h3><p class="muted" style="margin-bottom:13px">Correct answers divided by answered questions. Skipped questions are excluded from the accuracy denominator.</p><div class="chart-list">${subjectBars}</div></section>
    <section class="panel"><h3>Answer distribution</h3><p class="muted" style="margin-bottom:13px">${questionRows.length} question records across the latest fetched attempts.</p><div class="stack-track" role="img" aria-label="Correct ${overall.correct}, incorrect ${overall.incorrect}, skipped ${overall.skipped}, unvisited ${overall.unvisited}, other ${overall.other}"><span style="width:${(overall.correct / total) * 100}%;background:#27966c"></span><span style="width:${(overall.incorrect / total) * 100}%;background:#b34b5d"></span><span style="width:${(overall.skipped / total) * 100}%;background:#b18a39"></span><span style="width:${(overall.unvisited / total) * 100}%;background:#59657d"></span><span style="width:${(overall.other / total) * 100}%;background:#668bbd"></span></div><div class="chart-legend"><span class="legend-item"><i class="legend-dot" style="background:#27966c"></i>${overall.correct} correct</span><span class="legend-item"><i class="legend-dot" style="background:#b34b5d"></i>${overall.incorrect} incorrect</span><span class="legend-item"><i class="legend-dot" style="background:#b18a39"></i>${overall.skipped} skipped</span><span class="legend-item"><i class="legend-dot" style="background:#59657d"></i>${overall.unvisited} unvisited</span><span class="legend-item"><i class="legend-dot" style="background:#668bbd"></i>${overall.other} other</span></div></section>
    <section class="panel"><h3>Historical values</h3><p class="muted" style="margin-bottom:12px">Exact values used in the date-based charts.</p><div class="tablewrap"><table><thead><tr><th>Date</th><th>Test</th><th>Marks</th><th>%</th><th>Overall rank</th><th>Batch rank</th><th>City rank</th></tr></thead><tbody>${historyRows || '<tr><td colspan="7">No dated attempts returned.</td></tr>'}</tbody></table></div></section>`;
    bindChartPointDetails();
  }
  function subjectStatsForExam(exam) {
    const map = new Map();
    for (const q of questions(exam)) {
      const name = q.subjectName || "Unknown subject";
      if (!map.has(name))
        map.set(name, {
          name,
          questions: 0,
          correct: 0,
          incorrect: 0,
          skipped: 0,
          unvisited: 0,
          other: 0,
          marks: 0,
        });
      const row = map.get(name);
      row.questions++;
      if (yes(q.isRightAns)) row.correct++;
      else if (yes(q.isInCorrect)) row.incorrect++;
      else if (qstatus(q) === "Visited & skipped") row.skipped++;
      else if (qstatus(q) === "Never visited") row.unvisited++;
      else row.other++;
      row.marks += numericOrNull(q.marks) ?? 0;
    }
    return [...map.values()].map((x) => ({
      ...x,
      accuracy:
        x.correct + x.incorrect
          ? (x.correct / (x.correct + x.incorrect)) * 100
          : null,
    }));
  }
  function numericOrNull(value) {
    if (value === null || value === undefined || String(value).trim() === "")
      return null;
    const cleaned = String(value).replace(/,/g, "").replace(/%/g, "").trim();
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  function compareValue(exam, key) {
    const qs = questions(exam),
      counts = questionCounts(qs);
    if (key === "marks") return numericOrNull(result(exam).totalMarks);
    if (key === "maxMarks")
      return numericOrNull(
        result(exam).totalSubjectMarks ?? exam.metadata?.totalSubjectMarks,
      );
    if (key === "percentage") return attemptPercentage(exam);
    if (key === "accuracy")
      return counts.correct + counts.incorrect
        ? (counts.correct / (counts.correct + counts.incorrect)) * 100
        : null;
    if (key === "questions") return qs.length;
    if (key === "correct") return counts.correct;
    if (key === "incorrect") return counts.incorrect;
    if (key === "skipped") return counts.skipped;
    if (key === "unvisited") return counts.unvisited;
    if (key === "other") return counts.other;
    if (key === "rank")
      return numericOrNull(data(exam).rank ?? result(exam).rank);
    if (key === "batchRank")
      return numericOrNull(data(exam).batchRank ?? result(exam).batchRank);
    if (key === "cityRank")
      return numericOrNull(data(exam).cityRank ?? result(exam).cityRank);
    return null;
  }
  function compareDisplay(key, value) {
    if (value === null || value === undefined || !Number.isFinite(value))
      return "—";
    if (key === "percentage" || key === "accuracy")
      return value.toFixed(1) + "%";

    if (key === "marks" || key === "maxMarks") return value.toFixed(2);
    if (key === "rank" || key === "batchRank" || key === "cityRank")
      return Math.round(value).toLocaleString();
    return Math.round(value).toLocaleString();
  }
  function compareMetricRow(label, key, a, b, lowerBetter = false) {
    const av = compareValue(a, key),
      bv = compareValue(b, key);
    let delta = "No comparable values",
      tone = "";
    if (Number.isFinite(av) && Number.isFinite(bv)) {
      const d = bv - av;
      if (Math.abs(d) < 0.0001) {
        delta = "No change";
        tone = "";
      } else if (lowerBetter) {
        delta =
          d < 0
            ? "B improved by " + compareDisplay(key, Math.abs(d))
            : "B higher by " + compareDisplay(key, d);
        tone = d < 0 ? "oktext" : "warntext";
      } else {
        delta =
          d > 0
            ? "B improved by +" + compareDisplay(key, d)
            : "B lower by " + compareDisplay(key, Math.abs(d));
        tone = d > 0 ? "oktext" : "warntext";
      }
    }
    return `<tr><td>${label}</td><td>${esc(compareDisplay(key, av))}</td><td>${esc(compareDisplay(key, bv))}</td><td class="${tone}">${esc(delta)}</td></tr>`;
  }
  function compareSubjectRows(left, right) {
    const a = subjectStatsForExam(left),
      b = subjectStatsForExam(right),
      map = new Map();
    for (const row of a) map.set(row.name, { a: row, b: null });
    for (const row of b) {
      if (!map.has(row.name)) map.set(row.name, { a: null, b: row });
      else map.get(row.name).b = row;
    }
    return [...map.entries()]
      .sort((x, y) =>
        x[0].localeCompare(y[0], undefined, { sensitivity: "base" }),
      )
      .map(([name, pair]) => {
        const a = pair.a,
          b = pair.b;
        const val = (obj, key, formatter = (v) => v.toFixed(1)) =>
          obj && Number.isFinite(obj[key]) ? formatter(obj[key]) : "—";
        const count = (obj, key) => (obj ? obj[key] : 0);
        const delta = a && b ? b.marks - a.marks : null;
        const deltaText =
          delta === null ? "—" : (delta > 0 ? "+" : "") + delta.toFixed(2);
        const deltaTone =
          delta === null
            ? ""
            : delta > 0
              ? "oktext"
              : delta < 0
                ? "warntext"
                : "";
        return `<tr><td>${esc(name)}</td><td>${val(a, "marks")}</td><td>${val(b, "marks")}</td><td class="${deltaTone}">${deltaText}</td><td>${val(a, "accuracy", (v) => v.toFixed(1) + "%")}</td><td>${val(b, "accuracy", (v) => v.toFixed(1) + "%")}</td><td>${count(a, "correct")} / ${count(b, "correct")}</td><td>${count(a, "incorrect")} / ${count(b, "incorrect")}</td><td>${count(a, "skipped")} / ${count(b, "skipped")}</td></tr>`;
      })
      .join("");
  }
  function compareKpi(label, key, a, b, lowerBetter = false) {
    const av = compareValue(a, key),
      bv = compareValue(b, key);
    let delta = "Not available",
      tone = "";
    if (Number.isFinite(av) && Number.isFinite(bv)) {
      const d = bv - av;
      if (Math.abs(d) < 0.0001) delta = "No change";
      else if (lowerBetter) {
        delta =
          d < 0
            ? "Improved by " + compareDisplay(key, Math.abs(d))
            : "Increased by " + compareDisplay(key, d);
        tone = d < 0 ? "oktext" : "warntext";
      } else {
        delta =
          d > 0
            ? "Improved by +" + compareDisplay(key, d)
            : "Decreased by " + compareDisplay(key, Math.abs(d));
        tone = d > 0 ? "oktext" : "warntext";
      }
    }
    return `<div class="compare-kpi"><span class="k">${label}</span><span class="v">${esc(compareDisplay(key, bv))}</span><span class="compare-delta ${tone}">A: ${esc(compareDisplay(key, av))} · ${esc(delta)}</span></div>`;
  }
  function renderCompare() {
    const entries = state.exams
      .filter((e) => e.analysis)
      .sort(
        (a, b) =>
          (attemptDateInfo(a)?.time || 0) - (attemptDateInfo(b)?.time || 0),
      );
    if (entries.length < 2) {
      main.innerHTML =
        head(
          "Test comparison",
          "A structured comparison of scores, ranks, question outcomes and subject performance.",
        ) +
        '<div class="empty">Fetch and analyse at least two attempts to use Test Comparison.</div>';
      return;
    }
    const byKey = new Map(entries.map((e) => [e.key, e]));
    let left =
      byKey.get(state.compareLeftKey) ||
      entries[Math.max(0, entries.length - 2)];
    let right = byKey.get(state.compareRightKey) || entries[entries.length - 1];
    if (left.key === right.key) {
      left = entries[Math.max(0, entries.length - 2)];
      right = entries[entries.length - 1];
    }
    const leftDateTime = attemptDateInfo(left)?.time,
      rightDateTime = attemptDateInfo(right)?.time;
    if (
      leftDateTime !== null &&
      leftDateTime !== undefined &&
      rightDateTime !== null &&
      rightDateTime !== undefined &&
      leftDateTime > rightDateTime
    ) {
      const earlier = right;
      right = left;
      left = earlier;
    }
    state.compareLeftKey = left.key;
    state.compareRightKey = right.key;
    const opts = entries
      .map(
        (e) => `<option value="${esc(e.key)}">${esc(attemptLabel(e))}</option>`,
      )
      .join("");
    const leftPct = attemptPercentage(left),
      rightPct = attemptPercentage(right);
    const leftDate = attemptDateInfo(left)?.label || "Date unavailable";
    const rightDate = attemptDateInfo(right)?.label || "Date unavailable";
    const leftCounts = questionCounts(questions(left)),
      rightCounts = questionCounts(questions(right));
    const lq = questions(left).length,
      rq = questions(right).length;
    const subjectRows = compareSubjectRows(left, right);
    const leftMarks = compareValue(left, "marks"),
      rightMarks = compareValue(right, "marks");
    const leftMax = compareValue(left, "maxMarks"),
      rightMax = compareValue(right, "maxMarks");
    const bars = [
      { n: "Attempt A", v: leftPct },
      { n: "Attempt B", v: rightPct },
    ]
      .map(
        (x, i) =>
          `<div class="compare-bar-row"><span class="name">${x.n}</span><div class="chart-track"><div class="chart-fill ${i ? "good" : ""}" style="width:${x.v === null ? 0 : clamp(x.v, 0, 100, 0)}%"></div></div><span class="value">${x.v === null ? "—" : x.v.toFixed(1) + "%"}</span></div>`,
      )
      .join("");
    main.innerHTML =
      head(
        "Test comparison",
        "Select two attempts to compare scores, rank positions, answers and subject-level performance.",
      ) +
      `
    <section class="panel"><div class="compare-selects"><label>Attempt A<select class="field" id="compareLeft">${opts}</select></label><label>Attempt B<select class="field" id="compareRight">${opts}</select></label></div></section>
    <div class="compare-attempts">
      <section class="compare-attempt-card"><div class="compare-attempt-heading"><span class="compare-attempt-tag">ATTEMPT A</span>${examBadge(left)}</div><strong>${esc(data(left).testName || left.test.testName || "Exam")}</strong><span>${esc(leftDate)}</span><span>${esc(left.kind || "")}</span></section>
      <section class="compare-attempt-card"><div class="compare-attempt-heading"><span class="compare-attempt-tag">ATTEMPT B</span>${examBadge(right)}</div><strong>${esc(data(right).testName || right.test.testName || "Exam")}</strong><span>${esc(rightDate)}</span><span>${esc(right.kind || "")}</span></section>
    </div>
    <div class="compare-kpis">
      ${compareKpi("Marks · B (A shown below)", "marks", left, right)}
      ${compareKpi("Percentage · B (A shown below)", "percentage", left, right)}
      ${compareKpi("Answered accuracy · B (A shown below)", "accuracy", left, right)}
      ${compareKpi("Overall rank · B (A shown below)", "rank", left, right, true)}
      ${compareKpi("Batch rank · B (A shown below)", "batchRank", left, right, true)}
      ${compareKpi("City rank · B (A shown below)", "cityRank", left, right, true)}

    </div>
    <section class="panel"><h3>Score comparison</h3><div class="compare-bars">${bars}</div><div class="compare-score-caption"><span>A: ${leftMarks === null ? "—" : leftMarks.toFixed(2)} / ${leftMax === null ? "—" : leftMax.toFixed(2)}</span><span>B: ${rightMarks === null ? "—" : rightMarks.toFixed(2)} / ${rightMax === null ? "—" : rightMax.toFixed(2)}</span></div></section>
    <section class="panel"><h3>Overall result</h3><div class="tablewrap"><table><thead><tr><th>Metric</th><th>Attempt A</th><th>Attempt B</th><th>Difference</th></tr></thead><tbody>
      ${compareMetricRow("Marks obtained", "marks", left, right)}
      ${compareMetricRow("Maximum marks", "maxMarks", left, right)}
      ${compareMetricRow("Percentage", "percentage", left, right)}
      ${compareMetricRow("Answered-question accuracy", "accuracy", left, right)}
      ${compareMetricRow("Questions", "questions", left, right)}
    </tbody></table></div></section>
    <section class="panel"><h3>Rank standings</h3><p class="muted" style="margin-bottom:12px">A smaller rank number represents a stronger position. Missing ranks are left blank.</p><div class="rank-compare-grid">
      <div class="rank-compare-item"><span>Overall rank</span><strong>${esc(compareDisplay("rank", compareValue(left, "rank")))}</strong><small>→ ${esc(compareDisplay("rank", compareValue(right, "rank")))}</small></div>
      <div class="rank-compare-item"><span>Batch rank</span><strong>${esc(compareDisplay("batchRank", compareValue(left, "batchRank")))}</strong><small>→ ${esc(compareDisplay("batchRank", compareValue(right, "batchRank")))}</small></div>
      <div class="rank-compare-item"><span>City rank</span><strong>${esc(compareDisplay("cityRank", compareValue(left, "cityRank")))}</strong><small>→ ${esc(compareDisplay("cityRank", compareValue(right, "cityRank")))}</small></div>
    </div><div class="tablewrap" style="margin-top:13px"><table><thead><tr><th>Rank metric</th><th>Attempt A</th><th>Attempt B</th><th>Movement</th></tr></thead><tbody>${compareMetricRow("Overall rank", "rank", left, right, true)}${compareMetricRow("Batch rank", "batchRank", left, right, true)}${compareMetricRow("City rank", "cityRank", left, right, true)}</tbody></table></div></section>
    <section class="panel"><h3>Question outcomes</h3><div class="tablewrap"><table><thead><tr><th>Metric</th><th>Attempt A</th><th>Attempt B</th><th>Difference</th></tr></thead><tbody>
      ${compareMetricRow("Correct", "correct", left, right)}
      ${compareMetricRow("Incorrect", "incorrect", left, right, true)}
      ${compareMetricRow("Visited & skipped", "skipped", left, right, true)}
      ${compareMetricRow("Never visited", "unvisited", left, right, true)}
      ${compareMetricRow("Other status", "other", left, right)}
    </tbody></table></div><div class="compare-outcome-pair"><div><span>Attempt A outcomes</span><strong>${leftCounts.correct} correct · ${leftCounts.incorrect} incorrect · ${leftCounts.skipped} skipped · ${leftCounts.unvisited} unvisited</strong></div><div><span>Attempt B outcomes</span><strong>${rightCounts.correct} correct · ${rightCounts.incorrect} incorrect · ${rightCounts.skipped} skipped · ${rightCounts.unvisited} unvisited</strong></div></div></section>
    <section class="panel"><h3>Subject-by-subject breakdown</h3><p class="muted" style="margin-bottom:12px">Marks, accuracy and right/wrong/skipped answers for each subject. Values are shown as A / B where appropriate.</p><div class="tablewrap"><table class="subject-comparison-table"><thead><tr><th>Subject</th><th>Marks A</th><th>Marks B</th><th>Δ marks</th><th>Accuracy A</th><th>Accuracy B</th><th>Correct A / B</th><th>Incorrect A / B</th><th>Skipped A / B</th></tr></thead><tbody>${subjectRows || '<tr><td colspan="10">Subject-level question data is unavailable for these attempts.</td></tr>'}</tbody></table></div></section>`;
    $("#compareLeft").value = left.key;
    $("#compareRight").value = right.key;
    $("#compareLeft").onchange = (e) => {
      state.compareLeftKey = e.target.value;
      if (state.compareLeftKey === state.compareRightKey)
        state.compareRightKey =
          entries.find((x) => x.key !== state.compareLeftKey)?.key || "";
      renderCompare();
    };
    $("#compareRight").onchange = (e) => {
      state.compareRightKey = e.target.value;
      if (state.compareLeftKey === state.compareRightKey)
        state.compareLeftKey =
          entries.find((x) => x.key !== state.compareRightKey)?.key || "";
      renderCompare();
    };
  }
  function cleanForExport(value) {
    if (Array.isArray(value)) return value.map(cleanForExport);
    if (value && typeof value === "object") {
      const out = {};
      for (const [key, val] of Object.entries(value)) {
        out[key] = cleanForExport(val);
      }
      return out;
    }
    return value;
  }
  function archive() {
    const out = {
      exportedAt: new Date().toISOString(),
      settings: {
        years: state.years,
        pageSize: state.settings.pageSize,
        delay: state.settings.delay,
      },
      catalogue: cleanForExport(state.tests),
      latestFetch: cleanForExport(state.exams),
    };
    return out;
  }
  function toCSV(rows) {
    if (!rows.length) return "";
    const cols = [...new Set(rows.flatMap((x) => Object.keys(x)))];
    const cell = (v) => '"' + String(v ?? "").replace(/"/g, '""') + '"';
    return [
      cols.map(cell).join(","),
      ...rows.map((row) => cols.map((key) => cell(row[key])).join(",")),
    ].join("\\r\\n");
  }
  function download(name, content, type) {
    const blob = new Blob(["\\uFEFF", content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 20000);
  }
  function renderDownloads() {
    main.innerHTML =
      head(
        "Downloads",
        "Export your catalogue, latest attempts and question analysis.",
      ) +
      ` <section class="panel"> <h3>Export data</h3> <div class="row"> <button class="action" id="jsonExport">Complete archive · JSON</button> <button class="action secondary" id="catalogueExport">Catalogue · CSV</button> <button class="action secondary" id="summaryExport">Attempt summary · CSV</button> <button class="action secondary" id="questionExport">Questions · CSV</button> </div> </section> <section class="panel"> <h3>Current workspace</h3> <div class="gridcards"> <div class="metric"><strong>${state.tests.length}</strong><span>Catalogue tests</span></div><div class="metric"><strong>${state.exams.length}</strong><span>Latest attempts</span></div><div class="metric"><strong>${allQuestions().length}</strong><span>Question records</span></div><div class="metric"><strong>${state.errors.length}</strong><span>Current errors</span></div></div></section>`;
    $("#jsonExport").onclick = () => {
      download(
        "NPeek_Archive.json",
        JSON.stringify(archive(), null, 2),
        "application/json",
      );
    };
    $("#catalogueExport").onclick = () => {
      download(
        "NPeek_Catalogue.csv",
        toCSV(cleanForExport(state.tests)),
        "text/csv",
      );
    };
    $("#summaryExport").onclick = () => {
      const rows = state.exams
        .filter((e) => e.analysis)
        .map((e) => ({
          availability: e.kind,
          test: e.test.testName,
          attemptDate: data(e).attemptDate,
          marks: result(e).totalMarks,
          outOf: result(e).totalSubjectMarks,
          percentage: result(e).percentage,
          rank: data(e).rank,
          batchRank: data(e).batchRank,
          cityRank: data(e).cityRank,
        }));
      download("NPeek_Attempts.csv", toCSV(rows), "text/csv");
    };
    $("#questionExport").onclick = () => {
      const rows = allQuestions().map((x) => ({
        test: x.exam.test.testName,
        question: x.question.questionNo,
        subject: x.question.subjectName,
        status: qstatus(x.question),
        yourAnswer: answerLabel(x.question.studentAns),
        correctAnswer: answerLabel(x.question.rightAns),
        marks: x.question.marks,
      }));
      download("NPeek_Questions.csv", toCSV(rows), "text/csv");
    };
  }
  async function refreshEverything() {
    const button = document.getElementById("npeek-refresh-all");
    if (state.refreshing || state.fetching || state.loadingCatalogue) return;
    state.refreshing = true;
    if (button) {
      button.disabled = true;
      button.classList.add("is-spinning");
    }
    try {
      setStatus("Refreshing NPeek access…");
      const stored = await chrome.storage.local.get(["npeekLicenseKey"]);
      const key = String(stored?.npeekLicenseKey || "").trim();
      if (!key) throw new Error("KEY_REQUIRED");
      const licence = await npeekValidateLicence(key, { forceRefresh: true });
      const tier = licence.type === "pro" ? "pro" : "regular";
      await chrome.storage.local.set({
        npeekLicenseValidatedAt: Date.now(),
        npeekLicenseTier: tier,
        npeekLicenseExpiresAt: licence.expiresAt || "",
      });
      state.licenceType = tier;
      state.licenceKey = key;
      config.licenceType = tier;
      window.NPEEK_ACTIVE_TIER = tier;
      npeekSetTierBadge(tier);
      updateTierBadge();
      const previouslyLoaded = new Set(state.exams.map((e) => testKey(e.test)));
      const previouslySelected = new Set(state.selected);
      const keysToRefresh = previouslyLoaded.size
        ? previouslyLoaded
        : previouslySelected;
      const catalogueOk = await loadCatalogue();
      if (!catalogueOk) return;
      const eligible = state.tests.filter(
        (t) =>
          keysToRefresh.has(testKey(t)) &&
          fetchable(t) &&
          (isPro() || availability(t) !== "EARLY ACCESS"),
      );
      state.selected = new Set(eligible.map(testKey));
      if (state.selected.size) {
        await fetchSelected();
      } else {
        if (previouslyLoaded.size) {
          state.exams = [];
          questionIndexCache = null;
          state.selectedQuestion = null;
        }
        render();
        setStatus("Licence and test catalogue refreshed");
        addLog(
          "success",
          "Workspace refreshed",
          "Licence and test catalogue are up to date.",
        );
      }
    } catch (error) {
      const code = String(error?.message || error);
      addLog("warn", "Refresh could not complete", code);
      try {
        await chrome.storage.local.remove([
          "npeekLicenseValidatedAt",
          "npeekLicenseTier",
          "npeekLicenseExpiresAt",
        ]);
      } catch {}
      setStatus("Access verification failed");
      if (
        code === "KEY_REQUIRED" ||
        /KEY_|SIGNONS_DISABLED|LICENCE_SERVER|LICENCE_HTTP|LICENCE_SERVER_OUTDATED/.test(
          code,
        )
      ) {
        location.reload();
      } else {
        alert("Refresh failed: " + code);
      }
    } finally {
      state.refreshing = false;
      if (button) {
        button.disabled = false;
        button.classList.remove("is-spinning");
      }
    }
  }

  function renderSettings() {
    main.innerHTML =
      head("Settings", "Tune fetching speed and request reliability.") +
      `
  <section class="panel">
    <div class="notice" style="margin-bottom:14px"><strong>Recommended:</strong> page size 100 and 3 parallel requests. If NTSC starts returning rate-limit errors, reduce parallel requests to 1 or 2.</div>
    <div class="row">
      <label>Request delay (ms)<input class="field" id="delay" type="number" min="0" max="10000" value="${state.settings.delay}"></label>
      <label>Page size<input class="field" id="pageSize" type="number" min="1" max="100" value="${state.settings.pageSize}"></label>
      <label>Parallel requests<select class="field" id="concurrency"><option value="1" ${state.settings.concurrency === 1 ? "selected" : ""}>1 · safest</option><option value="2" ${state.settings.concurrency === 2 ? "selected" : ""}>2 · balanced</option><option value="3" ${state.settings.concurrency === 3 ? "selected" : ""}>3 · recommended</option><option value="4" ${state.settings.concurrency === 4 ? "selected" : ""}>4 · fastest</option></select></label>
      <label>Retries<input class="field" id="retries" type="number" min="0" max="3" value="${state.settings.retries}"></label>
      <label><input type="checkbox" id="retryEnabled" ${state.settings.retryEnabled ? "checked" : ""}> Retry temporary failures</label>
    </div>
    <div class="row" style="margin-top:14px">
      <button class="action" id="saveSettings">Save settings</button>
      <button class="action secondary" id="defaults">Restore defaults</button>
    </div>
    <p class="muted" style="margin-top:10px">Default: 100 rows per page · 3 parallel requests · no artificial delay · 1 retry · 25-second request timeout.</p>
  </section>
  <section class="panel"><div class="row spaced"><div><h3 style="margin:0 0 4px">Account</h3><p class="muted" style="margin:0">Log out of NPeek on this Chrome profile. Your NTSC portal session is not affected.</p></div><button class="action danger" id="npeek-logout">Log out of NPeek</button></div></section>`;
    $("#saveSettings").onclick = () => {
      state.settings.delay = clamp($("#delay").value, 0, 10000, DEFAULTS.delay);
      state.settings.pageSize = clamp(
        $("#pageSize").value,
        1,
        100,
        DEFAULTS.pageSize,
      );
      state.settings.concurrency = clamp(
        $("#concurrency").value,
        1,
        4,
        DEFAULTS.concurrency,
      );
      state.settings.retries = clamp(
        $("#retries").value,
        0,
        3,
        DEFAULTS.retries,
      );
      state.settings.retryEnabled = $("#retryEnabled").checked;
      persistSettings();
      addLog(
        "success",
        "Fetching settings saved",
        "Concurrency: " +
          state.settings.concurrency +
          "; page size: " +
          state.settings.pageSize,
      );
      renderSettings();
    };
    $("#defaults").onclick = () => {
      state.settings = { ...DEFAULTS };
      persistSettings();
      renderSettings();
    };
    $("#npeek-logout").onclick = async () => {
      if (
        !window.confirm(
          "Log out of NPeek on this Chrome profile? You will need your access key again.",
        )
      )
        return;
      try {
        await chrome.storage.local.remove([
          "npeekLicenseKey",
          "npeekLicenseValidatedAt",
          "npeekLicenseTier",
          "npeekLicenseExpiresAt",
          "npeekLicenseIdentityKey",
        ]);
      } catch {}
      location.reload();
    };
  }
  const closeButton = $("#npeek-close");
  if (closeButton) {
    closeButton.addEventListener("click", () => {
      if (config.host && config.host.parentNode) {
        config.host.parentNode.removeChild(config.host);
      } else if (
        typeof chrome !== "undefined" &&
        chrome.tabs &&
        chrome.tabs.getCurrent
      ) {
        chrome.tabs.getCurrent((tab) => {
          if (tab && tab.id !== undefined) chrome.tabs.remove(tab.id);
          else window.close();
        });
      } else {
        window.close();
      }
    });
  }
  $$("nav button").forEach((button) => {
    button.onclick = () => {
      if (button.dataset.page === "pro" && isPro()) return;
      state.page = button.dataset.page;
      render();
    };
  });
  window.addEventListener("error", (event) => {
    addLog(
      "error",
      "Browser runtime error",
      (event.message || "Unknown error") +
        (event.lineno ? " · line " + event.lineno : ""),
    );
  });
  window.addEventListener("unhandledrejection", (event) => {
    addLog("error", "Unhandled async error", safeError(event.reason));
  });
  render();
  setStatus("Ready");
  addLog("success", "NPeek ready");
  let licenceHeartbeatBusy = false;
  window.setInterval(async () => {
    if (
      licenceHeartbeatBusy ||
      document.visibilityState !== "visible" ||
      state.fetching ||
      state.refreshing ||
      state.loadingCatalogue
    )
      return;
    licenceHeartbeatBusy = true;
    try {
      const stored = await chrome.storage.local.get(["npeekLicenseKey"]);
      const key = String(stored?.npeekLicenseKey || "").trim();
      if (!key) return;
      const licence = await npeekValidateLicence(key, {
        identity: window.NPEEK_NTSC_IDENTITY,
      });
      const nextTier = licence.type === "pro" ? "pro" : "regular";
      const currentTier = state.licenceType === "pro" ? "pro" : "regular";
      await chrome.storage.local.set({
        npeekLicenseValidatedAt: Date.now(),
        npeekLicenseTier: nextTier,
        npeekLicenseExpiresAt: licence.expiresAt || "",
        npeekLicenseIdentityKey: window.NPEEK_NTSC_IDENTITY?.identityKey || "",
      });
      if (nextTier !== currentTier) {
        location.reload();
        return;
      }
    } catch (error) {
      const code = String(error?.message || error);
      if (
        /^(KEY_|SIGNONS_DISABLED|EMPTY_DATABASE|INVALID_FORMAT|INVALID_EXPIRY|LICENCE_SERVER_OUTDATED)/.test(
          code,
        )
      ) {
        try {
          await chrome.storage.local.remove([
            "npeekLicenseValidatedAt",
            "npeekLicenseTier",
            "npeekLicenseExpiresAt",
          ]);
        } catch {}
        location.reload();
        return;
      }
      addLog("warn", "Background licence check unavailable", code);
    } finally {
      licenceHeartbeatBusy = false;
    }
  }, 15000);
}

const NPEEK_REQUIRED_LICENSE_BUILD = "1.5.0w";
const NPEEK_LOCAL_LICENSE_LEASE_MS = 5000;
function npeekSetTierBadge(type) {
  const badge = document.getElementById("npeek-tier-badge");
  if (!badge) return;
  const tier =
    String(type || "regular").toLowerCase() === "pro" ? "pro" : "regular";
  badge.textContent = tier.toUpperCase();
  badge.className = "tier-badge " + tier;
  badge.hidden = false;
}

async function npeekValidateLicence(key, options = {}) {
  const endpoint = NPEEK_LICENSE_API_URL.trim();
  if (!endpoint || endpoint.includes("PASTE_YOUR_APPS_SCRIPT_WEB_APP_URL"))
    throw new Error("LICENCE_SERVER_NOT_CONFIGURED");
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      mode: "cors",
      cache: "no-store",
      redirect: "follow",
      headers: {
        "Content-Type": "text/plain;charset=UTF-8",
        Accept: "application/json",
      },
      body: JSON.stringify({
        action: "validate",
        key: String(key || "").trim(),
        identity: options.identity || window.NPEEK_NTSC_IDENTITY || null,
        forceRefresh: options.forceRefresh === true,
      }),
    });
  } catch (_) {
    throw new Error("LICENCE_SERVER_UNAVAILABLE");
  }
  let result;
  try {
    result = await response.json();
  } catch (_) {
    throw new Error("LICENCE_SERVER_BAD_RESPONSE");
  }
  if (!response.ok) throw new Error("LICENCE_HTTP_" + response.status);
  if (!result || typeof result !== "object")
    throw new Error("LICENCE_SERVER_BAD_RESPONSE");
  if (String(result.serverBuild || "") !== NPEEK_REQUIRED_LICENSE_BUILD)
    throw new Error("LICENCE_SERVER_OUTDATED");
  if (result.ok !== true)
    throw new Error(
      String(result.code || result.message || "KEY_REJECTED")
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_]/g, "_")
        .slice(0, 48),
    );
  return result;
}
async function npeekShowLicenceGate(
  message = "Enter your NPeek access key.",
  preset = "",
) {
  const main = document.getElementById("main");
  const status = document.getElementById("status");
  const sidebar = document.querySelector(".shell aside");
  const shell = document.querySelector(".shell");
  const badge = document.getElementById("npeek-tier-badge");
  if (sidebar) sidebar.style.display = "none";
  if (shell) shell.classList.add("license-gate");
  if (badge) {
    badge.hidden = true;
    badge.textContent = "";
    badge.className = "tier-badge";
  }
  status.textContent = "NPeek activation required";
  main.innerHTML = `<section class="panel npeek-activation-card">
    <div class="npeek-activation-brand">NPeek</div>
    <h2>Activate NPeek</h2>
    <p class="muted npeek-activation-subtitle">Enter your NPeek access key.</p>
    <div class="notice" id="npeek-license-message" style="margin:18px 0;display:none"></div>
    <label for="npeek-license-key" class="npeek-key-label">Access key</label>
    <input class="field npeek-key-input" id="npeek-license-key" type="password" autocomplete="off" spellcheck="false" placeholder="NPK-XXXX…">
    <button class="action npeek-activate-button" id="npeek-activate">Verify access key</button>
    <div class="npeek-license-status" id="npeek-license-status" role="status" aria-live="polite"></div>
    <p class="muted npeek-activation-footnote">Your NPeek access key is separate from your NTSC sign-in.</p>
  </section>`;
  const messageNode = document.getElementById("npeek-license-message");
  const defaultPrompt = "Enter your NPeek access key.";
  if (messageNode && message && message !== defaultPrompt) {
    messageNode.textContent = message;
    messageNode.style.display = "block";
  }
  const input = document.getElementById("npeek-license-key");
  input.value = preset;
  input.focus();
  return await new Promise((resolve) => {
    const button = document.getElementById("npeek-activate");
    const resultNode = document.getElementById("npeek-license-status");
    let finished = false;
    const finish = (value) => {
      if (finished) return;
      finished = true;
      resolve(value);
    };
    const activate = async () => {
      const key = String(input.value || "").trim();
      if (!key) {
        resultNode.textContent = "Enter your access key.";
        return;
      }
      button.disabled = true;
      input.disabled = true;
      resultNode.textContent = "Checking key…";
      try {
        const licence = await npeekValidateLicence(key, {
          identity: window.NPEEK_NTSC_IDENTITY,
        });
        await chrome.storage.local.set({
          npeekLicenseKey: key,
          npeekLicenseValidatedAt: Date.now(),
          npeekLicenseTier: licence.type === "pro" ? "pro" : "regular",
          npeekLicenseExpiresAt: licence.expiresAt || "",
          npeekLicenseIdentityKey:
            window.NPEEK_NTSC_IDENTITY?.identityKey || "",
        });
        window.NPEEK_ACTIVE_TIER = licence.type === "pro" ? "pro" : "regular";
        npeekSetTierBadge(window.NPEEK_ACTIVE_TIER);
        const refreshControl = document.getElementById("npeek-refresh-all");
        if (refreshControl) refreshControl.hidden = false;
        resultNode.textContent = "Access approved";
        status.textContent = "NPeek access approved";
        const sidebar = document.querySelector(".shell aside");
        const shell = document.querySelector(".shell");
        if (sidebar) sidebar.style.display = "";
        if (shell) shell.classList.remove("license-gate");
        finish({ ok: true, licence });
      } catch (error) {
        resultNode.textContent = String(error?.message || error);
        button.disabled = false;
        input.disabled = false;
        input.focus();
      }
    };
    button.addEventListener("click", activate);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") activate();
    });
  });
}

async function npeekEnsureLicence(identity) {
  window.NPEEK_NTSC_IDENTITY = identity || null;
  if (!identity || !identity.identityKey) {
    document.getElementById("status").textContent = "NTSC identity unavailable";
    throw new Error("NTSC_IDENTITY_UNAVAILABLE");
  }
  let savedKey = "";
  let stored = {};
  try {
    stored = await chrome.storage.local.get([
      "npeekLicenseKey",
      "npeekLicenseValidatedAt",
      "npeekLicenseTier",
      "npeekLicenseExpiresAt",
      "npeekLicenseIdentityKey",
    ]);
    savedKey = String(stored?.npeekLicenseKey || "").trim();
  } catch (_) {}
  if (savedKey) {
    const validatedAt = Number(stored?.npeekLicenseValidatedAt) || 0;
    const cachedTier = String(stored?.npeekLicenseTier || "").toLowerCase();
    const expiresAt = stored?.npeekLicenseExpiresAt
      ? Date.parse(stored.npeekLicenseExpiresAt)
      : NaN;
    const leaseFresh =
      validatedAt > 0 &&
      Date.now() - validatedAt >= 0 &&
      Date.now() - validatedAt < NPEEK_LOCAL_LICENSE_LEASE_MS;
    const notExpired = !Number.isFinite(expiresAt) || expiresAt > Date.now();
    const sameIdentity =
      String(stored?.npeekLicenseIdentityKey || "") ===
      String(identity.identityKey || "");
    if (
      leaseFresh &&
      sameIdentity &&
      (cachedTier === "regular" || cachedTier === "pro") &&
      notExpired
    ) {
      window.NPEEK_ACTIVE_TIER = cachedTier;
      npeekSetTierBadge(cachedTier);
      const refreshControl = document.getElementById("npeek-refresh-all");
      if (refreshControl) refreshControl.hidden = false;
      document.getElementById("status").textContent = "NPeek access approved";
      return true;
    }
    document.getElementById("status").textContent = "Verifying NPeek access…";
    try {
      const licence = await npeekValidateLicence(savedKey, { identity });
      const tier = licence.type === "pro" ? "pro" : "regular";
      await chrome.storage.local.set({
        npeekLicenseValidatedAt: Date.now(),
        npeekLicenseTier: tier,
        npeekLicenseExpiresAt: licence.expiresAt || "",
        npeekLicenseIdentityKey: identity.identityKey,
      });
      window.NPEEK_ACTIVE_TIER = tier;
      npeekSetTierBadge(tier);
      const refreshControl = document.getElementById("npeek-refresh-all");
      if (refreshControl) refreshControl.hidden = false;
      document.getElementById("status").textContent = "NPeek access approved";
      return true;
    } catch (error) {
      try {
        await chrome.storage.local.remove([
          "npeekLicenseValidatedAt",
          "npeekLicenseTier",
          "npeekLicenseExpiresAt",
        ]);
      } catch (_) {}
      return Boolean(
        await npeekShowLicenceGate(
          String(error?.message || "KEY_REJECTED"),
          savedKey,
        ),
      );
    }
  }
  return Boolean(await npeekShowLicenceGate());
}
(async function startNPeekExtension() {
  const ORIGIN = "https://ntsc.narayanatalent.com";
  const status = document.getElementById("status");
  const main = document.getElementById("main");
  status.textContent = "Finding your NTSC session…";
  try {
    const tabs = await chrome.tabs.query({});
    const portal = tabs.find((tab) => tab.url && tab.url.startsWith(ORIGIN));
    if (!portal) throw new Error("NTSC_PORTAL_NOT_OPEN");
    const injected = await chrome.scripting.executeScript({
      target: { tabId: portal.id },
      world: "MAIN",
      func: () => {
        try {
          const raw = JSON.parse(localStorage.getItem("user-detail") || "{}");
          const objects = [
            raw,
            raw.user,
            raw.student,
            raw.profile,
            raw.data,
            raw.userDetail,
            raw.studentDetail,
          ].filter((x) => x && typeof x === "object");
          const pick = (names) => {
            for (const obj of objects)
              for (const key of names) {
                const value = obj[key];
                if (
                  value !== undefined &&
                  value !== null &&
                  String(value).trim()
                )
                  return String(value).trim();
              }
            return "";
          };
          const token = String(
            raw.token || raw.accessToken || raw.access_token || "",
          );
          const studentId = pick([
            "studentId",
            "studentID",
            "student_id",
            "studentCode",
            "enrollmentNo",
            "enrollmentNumber",
            "registrationNo",
            "rollNo",
            "userId",
            "user_id",
            "id",
          ]);
          const email = pick([
            "email",
            "emailId",
            "email_id",
            "mail",
            "userEmail",
          ]);
          const name = pick([
            "fullName",
            "studentName",
            "name",
            "displayName",
            "username",
            "userName",
          ]);
          const identityKey = studentId
            ? "student:" + studentId.toLowerCase()
            : email
              ? "email:" + email.toLowerCase()
              : "";
          return {
            token,
            academicYear: Number(raw.academicYear) || 2026,
            identity: { name, email, studentId, identityKey },
          };
        } catch {
          return {
            token: "",
            academicYear: 2026,
            identity: { name: "", email: "", studentId: "", identityKey: "" },
          };
        }
      },
    });
    const session = injected?.[0]?.result || {};
    if (!session.token) throw new Error("NTSC_LOGIN_REQUIRED");
    if (!session.identity?.identityKey)
      throw new Error("NTSC_IDENTITY_UNAVAILABLE");
    window.NPEEK_NTSC_IDENTITY = session.identity;
    const token = session.token.startsWith("Bearer ")
      ? session.token
      : "Bearer " + session.token;
    status.textContent = "Checking NPeek access…";
    if (!(await npeekEnsureLicence(session.identity))) return;
    window.NPEEK_ACTIVE_TIER =
      window.NPEEK_ACTIVE_TIER === "pro" ? "pro" : "regular";
    status.textContent = "NTSC session connected";
    boot({
      token,
      origin: ORIGIN,
      academicYear: session.academicYear,
      portalTabId: portal.id,
      embedded: false,
      licenceType: window.NPEEK_ACTIVE_TIER,
    });
  } catch (error) {
    status.textContent = "Not connected";
    const code = String(error?.message || error);
    main.innerHTML = `<section class="panel" style="max-width:720px;margin:50px auto">
      <h2>Connect to NTSC</h2>
      <p class="muted">Sign in to the official NTSC portal before activating NPeek.</p>
      <div class="notice" id="npeek-connection-error"></div>
      <p style="margin-top:18px"><button class="action" id="retryConnect">Try again</button></p>
    </section>`;
    const detail = document.getElementById("npeek-connection-error");
    if (detail) detail.textContent = code;
    document
      .getElementById("retryConnect")
      ?.addEventListener("click", () => location.reload());
  }
})();
