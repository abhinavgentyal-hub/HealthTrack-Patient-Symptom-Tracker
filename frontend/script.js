"use strict";

(() => {
  const DEFAULT_PATIENT_ID = "P001";
  const PRESET_PATIENTS = new Set(["P001", "P002", "P003"]);
  const STOP_WORDS = new Set([
    "and", "the", "with", "for", "from", "after", "before", "during",
    "mild", "moderate", "severe", "low", "high", "grade", "slight",
    "morning", "evening", "night", "today", "persistent", "dull", "sharp",
    "feeling", "pain", "ache", "symptom", "symptoms",
  ]);

  const state = {
    activePatientId: DEFAULT_PATIENT_ID,
    chart: null,
    isLoading: false,
    isSubmitting: false,
    toastTimer: null,
    loadSeq: 0,
  };

  // Sidebar & navigation elements
  const sidebar = document.getElementById("app-sidebar");
  const sidebarToggle = document.getElementById("sidebar-toggle");
  const sidebarBackdrop = document.getElementById("sidebar-backdrop");
  const sidebarActivePatient = document.getElementById("sidebar-active-patient");
  const navLinks = Array.from(document.querySelectorAll(".nav-link"));

  // Topbar patient selector elements
  const patientSelectorForm = document.getElementById("patient-selector-form");
  const patientPreset = document.getElementById("patient-preset");
  const patientIdInput = document.getElementById("patient-id-input");
  const loadPatientBtn = document.getElementById("load-patient-btn");
  const refreshBtn = document.getElementById("refresh-btn");

  // Loading, banner & toast elements
  const loadingIndicator = document.getElementById("loading-indicator");
  const loadingText = document.getElementById("loading-text");
  const feedbackBanner = document.getElementById("feedback-banner");
  const feedbackText = document.getElementById("feedback-text");
  const feedbackDismiss = document.getElementById("feedback-dismiss");
  const toast = document.getElementById("toast");
  const toastIcon = document.getElementById("toast-icon");
  const toastMessage = document.getElementById("toast-message");
  const toastClose = document.getElementById("toast-close");

  // KPI elements
  const kpiTotalLogs = document.getElementById("kpi-total-logs");
  const kpiTotalSub = document.getElementById("kpi-total-sub");
  const kpiAvgSeverity = document.getElementById("kpi-avg-severity");
  const kpiAvgSub = document.getElementById("kpi-avg-sub");
  const kpiHighestSeverity = document.getElementById("kpi-highest-severity");
  const kpiHighestPill = document.getElementById("kpi-highest-pill");
  const kpiHighestSub = document.getElementById("kpi-highest-sub");
  const kpiFrequentSymptom = document.getElementById("kpi-frequent-symptom");
  const kpiFrequentSub = document.getElementById("kpi-frequent-sub");

  // Chart elements
  const chartCanvas = document.getElementById("daily-average-chart");
  const chartDaysBadge = document.getElementById("chart-days-badge");
  const chartLoadingOverlay = document.getElementById("chart-loading-overlay");
  const chartEmptyState = document.getElementById("chart-empty-state");

  // Form elements
  const symptomForm = document.getElementById("symptom-form");
  const formPatientId = document.getElementById("form-patient-id");
  const symptomDescription = document.getElementById("symptom-description");
  const descriptionCounter = document.getElementById("description-counter");
  const severitySlider = document.getElementById("severity-slider");
  const severityValueDisplay = document.getElementById("severity-value-display");
  const severityLabelBadge = document.getElementById("severity-label-badge");
  const formInlineError = document.getElementById("form-inline-error");
  const submitSymptomBtn = document.getElementById("submit-symptom-btn");
  const submitSpinner = submitSymptomBtn.querySelector(".btn-spinner");
  const submitBtnText = document.getElementById("submit-btn-text");

  // Table elements
  const tableBody = document.getElementById("symptoms-table-body");
  const tableCountPill = document.getElementById("table-count-pill");

  function getSeverityMeta(severity) {
    if (severity <= 3) {
      return { label: "Mild", pillClass: "severity-mild", barClass: "fill-mild" };
    }
    if (severity <= 6) {
      return { label: "Moderate", pillClass: "severity-moderate", barClass: "fill-moderate" };
    }
    return { label: "Severe", pillClass: "severity-severe", barClass: "fill-severe" };
  }

  function formatReadableUtc(isoString) {
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) {
      return { readable: isoString, iso: isoString };
    }
    const readable = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "UTC",
    }).format(date) + " UTC";
    const iso = date.toISOString().replace("T", " ").replace(/\.\d+Z$/, "Z");
    return { readable, iso };
  }

  function showToast(type, message) {
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
    }
    toast.className = `toast ${type === "error" ? "toast-error" : "toast-success"}`;
    toastIcon.textContent = type === "error" ? "!" : "✓";
    toastMessage.textContent = message;
    state.toastTimer = setTimeout(() => {
      toast.className = "toast hidden";
    }, 5000);
  }

  function hideToast() {
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }
    toast.className = "toast hidden";
  }

  function showBanner(type, message) {
    feedbackBanner.className = `feedback-banner ${type}`;
    feedbackText.textContent = message;
  }

  function hideBanner() {
    feedbackBanner.className = "feedback-banner hidden";
    feedbackText.textContent = "";
  }

  function showInlineError(message) {
    formInlineError.textContent = message;
    formInlineError.classList.remove("hidden");
  }

  function clearInlineError() {
    formInlineError.textContent = "";
    formInlineError.classList.add("hidden");
  }

  function setSidebarOpen(open) {
    sidebar.classList.toggle("open", open);
    sidebarBackdrop.classList.toggle("hidden", !open);
    sidebarToggle.setAttribute("aria-expanded", String(open));
  }

  function updateSliderDisplay() {
    const val = Number(severitySlider.value);
    const meta = getSeverityMeta(val);
    severityValueDisplay.textContent = String(val);
    severityLabelBadge.textContent = meta.label;
    severityLabelBadge.className = `severity-pill ${meta.pillClass}`;
  }

  function updateDescriptionCounter() {
    descriptionCounter.textContent = `${symptomDescription.value.length} / 1000`;
  }

  function computeMostFrequentSymptom(records) {
    if (records.length === 0) {
      return { label: "—", subtext: "No logs recorded", title: "" };
    }

    const exactCounts = new Map();
    const displayMap = new Map();
    for (const rec of records) {
      const cleaned = rec.description.trim();
      const key = cleaned.toLowerCase();
      exactCounts.set(key, (exactCounts.get(key) || 0) + 1);
      if (!displayMap.has(key)) {
        displayMap.set(key, cleaned);
      }
    }

    let topExactKey = null;
    let topExactCount = 0;
    for (const [key, count] of exactCounts.entries()) {
      if (count > topExactCount) {
        topExactCount = count;
        topExactKey = key;
      }
    }

    if (topExactCount >= 2 || records.length === 1) {
      const text = displayMap.get(topExactKey);
      return {
        label: text,
        subtext: `${topExactCount} log${topExactCount === 1 ? "" : "s"}`,
        title: text,
      };
    }

    // When descriptions are distinct prose, identify the most recurring clinical keyword.
    const wordCounts = new Map();
    for (const rec of records) {
      const seenInRecord = new Set();
      const tokens = rec.description.toLowerCase().match(/[a-z]{3,}/g) || [];
      for (const word of tokens) {
        if (!STOP_WORDS.has(word) && !seenInRecord.has(word)) {
          seenInRecord.add(word);
          wordCounts.set(word, (wordCounts.get(word) || 0) + 1);
        }
      }
    }

    let topWord = null;
    let topWordCount = 0;
    for (const [word, count] of wordCounts.entries()) {
      if (count > topWordCount) {
        topWordCount = count;
        topWord = word;
      }
    }

    if (topWord && topWordCount >= 2) {
      const formatted = topWord.charAt(0).toUpperCase() + topWord.slice(1);
      return {
        label: formatted,
        subtext: `Mentioned in ${topWordCount} logs`,
        title: `${formatted} (appears across ${topWordCount} logs)`,
      };
    }

    return {
      label: "All distinct",
      subtext: `${records.length} unique entries`,
      title: "All logged symptom descriptions are unique",
    };
  }

  async function extractErrorMessage(response) {
    const fallback = `Server returned HTTP ${response.status}.`;
    try {
      const data = await response.json();
      if (typeof data.detail === "string") {
        return data.detail;
      }
      if (Array.isArray(data.detail) && data.detail.length > 0) {
        return data.detail
          .map((item) => {
            const loc = Array.isArray(item.loc) ? item.loc[item.loc.length - 1] : "";
            return loc ? `${loc}: ${item.msg}` : item.msg;
          })
          .join(" | ");
      }
      return fallback;
    } catch {
      return fallback;
    }
  }

  function setLoadingState(loading, patientId = state.activePatientId) {
    state.isLoading = loading;
    patientPreset.disabled = loading;
    loadPatientBtn.disabled = loading;
    refreshBtn.disabled = loading;
    loadingText.textContent = `Loading records for ${patientId}...`;
    loadingIndicator.classList.toggle("hidden", !loading);
    chartLoadingOverlay.classList.toggle("hidden", !loading);

    if (loading) {
      chartEmptyState.classList.add("hidden");
      tableBody.innerHTML = "";
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 4;
      cell.className = "table-state-cell";
      cell.textContent = `Loading symptom logs for ${patientId}...`;
      row.appendChild(cell);
      tableBody.appendChild(row);
    }
  }

  function renderSummaryCards(patientId, records, dailyAverages) {
    kpiTotalLogs.textContent = String(records.length);
    kpiTotalSub.textContent = `Patient ${patientId} · all time`;

    if (records.length === 0) {
      kpiAvgSeverity.textContent = "—";
      kpiAvgSub.textContent = "All time · 0 records";
      kpiHighestSeverity.textContent = "—";
      kpiHighestPill.className = "severity-pill hidden";
      kpiHighestSub.textContent = "No logs recorded";
    } else {
      const sum = records.reduce((acc, rec) => acc + rec.severity, 0);
      kpiAvgSeverity.textContent = `${(sum / records.length).toFixed(1)} / 10`;
      kpiAvgSub.textContent = `All time · ${records.length} record${records.length === 1 ? "" : "s"}`;

      let highest = records[0];
      for (const rec of records) {
        if (rec.severity >= highest.severity) {
          highest = rec;
        }
      }
      const meta = getSeverityMeta(highest.severity);
      kpiHighestSeverity.textContent = `${highest.severity} / 10`;
      kpiHighestPill.textContent = meta.label;
      kpiHighestPill.className = `severity-pill ${meta.pillClass}`;
      kpiHighestSub.textContent = formatReadableUtc(highest.timestamp).readable;
    }

    const freq = computeMostFrequentSymptom(records);
    kpiFrequentSymptom.textContent = freq.label;
    kpiFrequentSymptom.title = freq.title;
    kpiFrequentSub.textContent = freq.subtext;
  }

  function renderHistoryTable(records, patientId) {
    tableBody.innerHTML = "";
    tableCountPill.textContent = `${records.length} log${records.length === 1 ? "" : "s"}`;

    if (records.length === 0) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 4;
      cell.className = "table-state-cell";
      cell.textContent = `No symptom logs found for ${patientId}. Use the form to record the first entry.`;
      row.appendChild(cell);
      tableBody.appendChild(row);
      return;
    }

    for (const record of records) {
      const tr = document.createElement("tr");

      const idTd = document.createElement("td");
      idTd.className = "mono";
      idTd.textContent = `#${record.id}`;

      const dateTd = document.createElement("td");
      dateTd.className = "date-cell";
      const formatted = formatReadableUtc(record.timestamp);
      const readableSpan = document.createElement("span");
      readableSpan.className = "date-readable";
      readableSpan.textContent = formatted.readable;
      const isoSpan = document.createElement("span");
      isoSpan.className = "date-iso mono";
      isoSpan.textContent = formatted.iso;
      dateTd.append(readableSpan, isoSpan);

      const descTd = document.createElement("td");
      descTd.textContent = record.description;

      const sevTd = document.createElement("td");
      const sevWrap = document.createElement("div");
      sevWrap.className = "severity-cell";

      const meta = getSeverityMeta(record.severity);
      const pill = document.createElement("span");
      pill.className = `severity-pill ${meta.pillClass}`;
      pill.textContent = `${record.severity} · ${meta.label}`;

      const meter = document.createElement("div");
      meter.className = "severity-meter";
      meter.setAttribute("aria-hidden", "true");
      const fill = document.createElement("div");
      fill.className = `severity-meter-fill ${meta.barClass}`;
      fill.style.width = `${record.severity * 10}%`;
      meter.appendChild(fill);

      sevWrap.append(pill, meter);
      sevTd.appendChild(sevWrap);

      tr.append(idTd, dateTd, descTd, sevTd);
      tableBody.appendChild(tr);
    }
  }

  function renderDailyChart(dailyAverages) {
    chartDaysBadge.textContent = `${dailyAverages.length} UTC day${dailyAverages.length === 1 ? "" : "s"}`;

    if (dailyAverages.length === 0) {
      if (state.chart) {
        state.chart.destroy();
        state.chart = null;
      }
      chartEmptyState.querySelector(".empty-title").textContent = "No 30-day trend data yet";
      chartEmptyState.querySelector(".empty-desc").textContent =
        "Submit a symptom entry to plot daily UTC severity averages for this patient.";
      chartEmptyState.classList.remove("hidden");
      return;
    }

    if (typeof Chart === "undefined") {
      chartEmptyState.querySelector(".empty-title").textContent = "Chart library unavailable";
      chartEmptyState.querySelector(".empty-desc").textContent =
        "Chart.js failed to load, but daily average metrics were retrieved successfully.";
      chartEmptyState.classList.remove("hidden");
      return;
    }

    chartEmptyState.classList.add("hidden");

    const byDate = new Map(dailyAverages.map((point) => [point.date, point]));
    const now = new Date();
    const y = now.getUTCFullYear();
    const m = now.getUTCMonth();
    const d = now.getUTCDate();

    const labels = [];
    const values = [];
    const counts = [];
    for (let i = 29; i >= 0; i -= 1) {
      const dateStr = new Date(Date.UTC(y, m, d - i)).toISOString().slice(0, 10);
      const entry = byDate.get(dateStr);
      labels.push(dateStr);
      values.push(entry ? entry.average_severity : null);
      counts.push(entry ? entry.record_count : 0);
    }

    if (state.chart) {
      state.chart.destroy();
    }

    const ctx = chartCanvas.getContext("2d");
    const gradient = ctx.createLinearGradient(0, 0, 0, 320);
    gradient.addColorStop(0, "rgba(13, 148, 136, 0.22)");
    gradient.addColorStop(1, "rgba(2, 132, 199, 0.02)");

    state.chart = new Chart(chartCanvas, {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            label: "Daily Average Severity",
            data: values,
            borderColor: "#0d9488",
            backgroundColor: gradient,
            borderWidth: 2.75,
            pointBackgroundColor: "#0284c7",
            pointBorderColor: "#ffffff",
            pointBorderWidth: 2,
            pointRadius: 5,
            pointHoverRadius: 7,
            spanGaps: true,
            fill: true,
            tension: 0.28,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          mode: "index",
          intersect: false,
        },
        plugins: {
          legend: {
            display: false,
          },
          tooltip: {
            backgroundColor: "#0f172a",
            padding: 10,
            cornerRadius: 8,
            callbacks: {
              label(context) {
                if (context.parsed.y === null) {
                  return "No logs recorded";
                }
                const count = counts[context.dataIndex];
                return `Avg Severity: ${context.parsed.y.toFixed(2)} / 10 (${count} log${count === 1 ? "" : "s"})`;
              },
            },
          },
        },
        scales: {
          x: {
            grid: {
              display: false,
            },
            ticks: {
              color: "#475569",
              autoSkip: true,
              maxTicksLimit: 10,
              maxRotation: 0,
            },
            title: {
              display: true,
              text: "UTC Date",
              color: "#475569",
              font: { size: 12, weight: "600" },
            },
          },
          y: {
            min: 0,
            max: 10,
            ticks: {
              stepSize: 1,
              color: "#475569",
            },
            grid: {
              color: "#e2e8f0",
            },
            title: {
              display: true,
              text: "Average Severity (1–10)",
              color: "#475569",
              font: { size: 12, weight: "600" },
            },
          },
        },
      },
    });
  }

  function syncPatientControls(patientId) {
    state.activePatientId = patientId;
    patientIdInput.value = patientId;
    formPatientId.value = patientId;
    sidebarActivePatient.textContent = patientId;
    patientPreset.value = PRESET_PATIENTS.has(patientId) ? patientId : "custom";
  }

  async function loadPatientDashboard(rawPatientId, { notifyOnSuccess = false } = {}) {
    const cleanId = rawPatientId.trim();
    if (!cleanId) {
      showBanner("error", "Please enter a non-empty Patient ID before loading records.");
      patientIdInput.focus();
      return;
    }

    hideBanner();
    syncPatientControls(cleanId);
    const seq = ++state.loadSeq;
    setLoadingState(true, cleanId);

    const encodedId = encodeURIComponent(cleanId);
    try {
      const [symptomsRes, analyticsRes] = await Promise.all([
        fetch(`/symptoms/${encodedId}`),
        fetch(`/analytics/daily-average/${encodedId}`),
      ]);

      if (!symptomsRes.ok) {
        const msg = await extractErrorMessage(symptomsRes);
        throw new Error(
          symptomsRes.status >= 500
            ? `Server error (${symptomsRes.status}): ${msg}`
            : `Validation error (${symptomsRes.status}): ${msg}`
        );
      }

      if (!analyticsRes.ok) {
        const msg = await extractErrorMessage(analyticsRes);
        throw new Error(
          analyticsRes.status >= 500
            ? `Server error (${analyticsRes.status}): ${msg}`
            : `Validation error (${analyticsRes.status}): ${msg}`
        );
      }

      const [records, dailyAverages] = await Promise.all([
        symptomsRes.json(),
        analyticsRes.json(),
      ]);

      if (seq !== state.loadSeq) {
        return;
      }

      renderSummaryCards(cleanId, records, dailyAverages);
      renderHistoryTable(records, cleanId);
      renderDailyChart(dailyAverages);

      if (notifyOnSuccess) {
        showToast("success", `Loaded ${records.length} log(s) for ${cleanId}.`);
      }
    } catch (error) {
      if (seq !== state.loadSeq) {
        return;
      }
      const isNetworkFailure = error instanceof TypeError;
      const message = isNetworkFailure
        ? "Network error: Unable to reach the HealthTrack server. Check your connection and try again."
        : error.message || "Unexpected error while loading patient records.";

      showBanner("error", message);
      showToast("error", message);
      renderSummaryCards(cleanId, [], []);
      if (state.chart) {
        state.chart.destroy();
        state.chart = null;
      }
      chartDaysBadge.textContent = "0 UTC days";
      chartEmptyState.querySelector(".empty-title").textContent = "Unable to load trend chart";
      chartEmptyState.querySelector(".empty-desc").textContent = message;
      chartEmptyState.classList.remove("hidden");

      tableCountPill.textContent = "0 logs";
      tableBody.innerHTML = "";
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 4;
      cell.className = "table-state-cell";
      cell.textContent = message;
      row.appendChild(cell);
      tableBody.appendChild(row);
    } finally {
      if (seq === state.loadSeq) {
        setLoadingState(false, cleanId);
      }
    }
  }

  function setSubmittingState(submitting) {
    state.isSubmitting = submitting;
    submitSymptomBtn.disabled = submitting;
    submitSpinner.classList.toggle("hidden", !submitting);
    submitBtnText.textContent = submitting ? "Saving Symptom..." : "Log Symptom Entry";
  }

  async function handleFormSubmit(event) {
    event.preventDefault();
    if (state.isSubmitting) {
      return;
    }

    clearInlineError();
    hideBanner();

    const patientId = formPatientId.value.trim();
    const description = symptomDescription.value.trim();
    const severity = Number(severitySlider.value);

    if (!patientId) {
      showInlineError("Patient ID is required and cannot be whitespace-only.");
      formPatientId.focus();
      return;
    }
    if (!description) {
      showInlineError("Symptom description is required and cannot be whitespace-only.");
      symptomDescription.focus();
      return;
    }
    if (!Number.isInteger(severity) || severity < 1 || severity > 10) {
      showInlineError("Severity must be a whole number between 1 and 10.");
      return;
    }

    setSubmittingState(true);
    try {
      const response = await fetch("/symptoms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patient_id: patientId,
          description,
          severity,
        }),
      });

      if (!response.ok) {
        const msg = await extractErrorMessage(response);
        if (response.status === 422 || response.status === 400) {
          showInlineError(msg);
          showBanner("error", `Validation error: ${msg}`);
        } else {
          showBanner("error", `Server error (${response.status}): ${msg}`);
          showToast("error", `Server error (${response.status}): ${msg}`);
        }
        return;
      }

      const created = await response.json();
      symptomDescription.value = "";
      updateDescriptionCounter();
      await loadPatientDashboard(created.patient_id, { notifyOnSuccess: false });

      const readableTime = formatReadableUtc(created.timestamp).readable;
      const successMsg = `Logged symptom #${created.id} for ${created.patient_id} (Severity ${created.severity}/10 · ${readableTime}).`;
      showToast("success", successMsg);
    } catch (error) {
      const isNetworkFailure = error instanceof TypeError;
      const msg = isNetworkFailure
        ? "Network error: Could not connect to the HealthTrack server."
        : error.message || "Unexpected error while saving symptom log.";
      showBanner("error", msg);
      showToast("error", msg);
    } finally {
      setSubmittingState(false);
    }
  }

  // Sidebar & mobile drawer interactions
  sidebarToggle.addEventListener("click", () => {
    const isOpen = sidebar.classList.contains("open");
    setSidebarOpen(!isOpen);
  });

  sidebarBackdrop.addEventListener("click", () => setSidebarOpen(false));

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && sidebar.classList.contains("open")) {
      setSidebarOpen(false);
    }
  });

  for (const link of navLinks) {
    link.addEventListener("click", () => {
      for (const item of navLinks) {
        item.classList.remove("active");
      }
      link.classList.add("active");
      if (window.innerWidth <= 900) {
        setSidebarOpen(false);
      }
      if (link.dataset.section === "section-log") {
        setTimeout(() => symptomDescription.focus(), 180);
      }
    });
  }

  // Patient selector & form events
  patientPreset.addEventListener("change", () => {
    if (patientPreset.value !== "custom") {
      loadPatientDashboard(patientPreset.value, { notifyOnSuccess: true });
    } else {
      patientIdInput.value = "";
      patientIdInput.focus();
    }
  });

  patientSelectorForm.addEventListener("submit", (event) => {
    event.preventDefault();
    loadPatientDashboard(patientIdInput.value, { notifyOnSuccess: true });
  });

  refreshBtn.addEventListener("click", () => {
    loadPatientDashboard(state.activePatientId, { notifyOnSuccess: true });
  });

  severitySlider.addEventListener("input", updateSliderDisplay);
  symptomDescription.addEventListener("input", () => {
    updateDescriptionCounter();
    clearInlineError();
  });
  formPatientId.addEventListener("input", clearInlineError);
  symptomForm.addEventListener("submit", handleFormSubmit);
  feedbackDismiss.addEventListener("click", hideBanner);
  toastClose.addEventListener("click", hideToast);

  // Initial render
  updateSliderDisplay();
  updateDescriptionCounter();
  loadPatientDashboard(DEFAULT_PATIENT_ID, { notifyOnSuccess: false });
})();
