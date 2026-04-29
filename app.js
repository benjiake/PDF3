const pdfInput = document.getElementById("pdfFile");
const arkKeyInput = document.getElementById("arkKey");
const baseUrlInput = document.getElementById("baseUrl");
const modelNameInput = document.getElementById("modelName");
const pageLimitInput = document.getElementById("pageLimit");
const attemptCountInput = document.getElementById("attemptCount");
const pageConcurrencyInput = document.getElementById("pageConcurrency");
const testBtn = document.getElementById("testBtn");
const startBtn = document.getElementById("startBtn");
const exportHtmlBtn = document.getElementById("exportHtmlBtn");
const exportPdfBtn = document.getElementById("exportPdfBtn");
const clearCacheBtn = document.getElementById("clearCacheBtn");
const pdfViewer = document.getElementById("pdfViewer");
const resultViewer = document.getElementById("resultViewer");
const statusEl = document.getElementById("status");
const pageCountEl = document.getElementById("pageCount");
const progressText = document.getElementById("progressText");

const metricTotal = document.getElementById("metricTotal");
const metricRunning = document.getElementById("metricRunning");
const metricDone = document.getElementById("metricDone");
const metricSuccess = document.getElementById("metricSuccess");
const metricFailed = document.getElementById("metricFailed");
const metricAttempts = document.getElementById("metricAttempts");
const metricCacheHits = document.getElementById("metricCacheHits");

pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

const CACHE_PREFIX = "pdf_translator_cache_v56:";
const state = {
  pages: [],
  documentAnalysis: null,
  stats: {
    totalPages: 0,
    runningPages: 0,
    donePages: 0,
    successPages: 0,
    failedPages: 0,
    cacheHits: 0,
    finishedAttempts: 0,
    totalAttempts: 0
  }
};

function safeGetCache(key) {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    return raw ? JSON.parse(raw) : null;
  } catch (error) {
    return null;
  }
}

function safeSetCache(key, value) {
  try {
    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(value));
  } catch (error) {
  }
}

function clearAllTranslatorCache() {
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(CACHE_PREFIX)) keys.push(key);
    }
    keys.forEach(function(key) { localStorage.removeItem(key); });
    return keys.length;
  } catch (error) {
    return 0;
  }
}

function computePageHash(canvas) {
  const sample = document.createElement("canvas");
  const sw = 32;
  const sh = 32;
  sample.width = sw;
  sample.height = sh;
  const ctx = sample.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, sw, sh);
  const data = ctx.getImageData(0, 0, sw, sh).data;

  let total = 0;
  const grays = [];
  for (let i = 0; i < data.length; i += 4) {
    const gray = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    grays.push(gray);
    total += gray;
  }
  const avg = total / Math.max(1, grays.length);

  let bits = "";
  for (let i = 0; i < grays.length; i++) {
    bits += grays[i] >= avg ? "1" : "0";
  }

  let hash = "";
  for (let i = 0; i < bits.length; i += 4) {
    hash += parseInt(bits.slice(i, i + 4), 2).toString(16);
  }
  return hash;
}

function setStatus(message, type) {
  statusEl.className = "status";
  if (type) statusEl.classList.add(type);
  statusEl.textContent = message;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function containsHangul(text) {
  return /[\uac00-\ud7a3]/.test(String(text || ""));
}

function normalizeModelResponse(text) {
  let raw = String(text || "").trim();

  if (raw.startsWith("```")) {
    const firstNewline = raw.indexOf("\n");
    if (firstNewline !== -1) raw = raw.slice(firstNewline + 1);
    if (raw.endsWith("```")) raw = raw.slice(0, -3);
    raw = raw.trim();
  }

  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start !== -1 && end !== -1 && end > start) {
    raw = raw.slice(start, end + 1);
  }

  return raw;
}

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (Number.isNaN(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function normalizeConfidence(value) {
  const str = String(value || "").trim();
  if (["高", "中", "低"].includes(str)) return str;
  const lower = str.toLowerCase();
  if (lower.includes("high")) return "高";
  if (lower.includes("medium") || lower.includes("mid")) return "中";
  if (lower.includes("low")) return "低";
  return "中";
}

function confidenceScore(value) {
  const conf = normalizeConfidence(value);
  if (conf === "高") return 20;
  if (conf === "中") return 10;
  return 4;
}

function sanitizeNote(note, index) {
  if (typeof note === "string") {
    return {
      dimension: "分析" + (index + 1),
      analysis: note.trim(),
      confidence: "中"
    };
  }

  return {
    dimension: String(note.dimension || ("分析" + (index + 1))).trim() || ("分析" + (index + 1)),
    analysis: String(note.analysis || note.insight || note.text || "").trim(),
    confidence: normalizeConfidence(note.confidence)
  };
}

function normalizeBlocks(blocks) {
  const sorted = (blocks || []).slice().sort(function(a, b) {
    return (a.y - b.y) || (a.x - b.x);
  });

  return sorted.map(function(block) {
    const padX = Math.min(6, Math.max(2, block.w * 0.02));
    const padY = Math.min(6, Math.max(2, block.h * 0.04));
    const newX = clampNumber(block.x + padX, 0, 1000, block.x);
    const newY = clampNumber(block.y + padY, 0, 1000, block.y);
    const newW = clampNumber(block.w - padX * 2, 1, 1000, block.w);
    const newH = clampNumber(block.h - padY * 2, 1, 1000, block.h);
    return {
      x: newX,
      y: newY,
      w: newW,
      h: newH,
      text: block.text,
      fontSize: block.fontSize,
      align: block.align
    };
  });
}


function overlapAreaSimple(a, b) {
  const ax2 = a.x + a.w;
  const ay2 = a.y + a.h;
  const bx2 = b.x + b.w;
  const by2 = b.y + b.h;
  const overlapW = Math.max(0, Math.min(ax2, bx2) - Math.max(a.x, b.x));
  const overlapH = Math.max(0, Math.min(ay2, by2) - Math.max(a.y, b.y));
  return overlapW * overlapH;
}

function estimateReadableFont(block) {
  const textLen = String(block.text || "").length;
  let size = clampNumber(block.fontSize, 10, 40, 16);
  if (textLen > 40) size = Math.min(size, 18);
  if (textLen > 90) size = Math.min(size, 16);
  if (textLen > 150) size = Math.min(size, 14);
  if (block.h < 36) size = Math.min(size, 13);
  if (block.h > 120 && textLen < 36) size = Math.min(26, size + 2);
  size = Math.max(12, size);
  return size;
}

function resolveBlockCollisions(blocks) {
  const items = (blocks || []).map(function(block) { return { ...block }; })
    .sort(function(a, b) { return (a.y - b.y) || (a.x - b.x); });
  const gap = 6;

  for (let i = 0; i < items.length; i++) {
    const current = items[i];
    for (let j = 0; j < i; j++) {
      const prev = items[j];
      const overlap = overlapAreaSimple(prev, current);
      const minArea = Math.max(1, Math.min(prev.w * prev.h, current.w * current.h));
      if (overlap > minArea * 0.22) {
        const prevBottom = prev.y + prev.h;
        if (prevBottom + gap < 1000 && prevBottom > current.y) {
          current.y = Math.min(1000 - current.h, prevBottom + gap);
        }
      }
    }
    if (current.x + current.w > 1000) current.w = Math.max(1, 1000 - current.x);
    if (current.y + current.h > 1000) current.h = Math.max(1, 1000 - current.y);
  }

  return items.map(function(block) {
    return {
      ...block,
      fontSize: estimateReadableFont(block)
    };
  });
}

function prepareBlocksForRender(blocks) {
  return resolveBlockCollisions(normalizeBlocks(blocks));
}

function sanitizeResult(data) {
  const srcBlocks = Array.isArray(data && data.blocks) ? data.blocks : [];
  const blocks = srcBlocks.map(function(block) {
    return {
      x: clampNumber(block.x, 0, 1000, 0),
      y: clampNumber(block.y, 0, 1000, 0),
      w: clampNumber(block.w, 1, 1000, 200),
      h: clampNumber(block.h, 1, 1000, 50),
      text: String(block.text || "").trim(),
      fontSize: clampNumber(block.fontSize, 10, 40, 16),
      align: ["left", "center", "right"].includes(block.align) ? block.align : "left"
    };
  }).filter(function(block) {
    return block.text;
  });

  const notes = Array.isArray(data && data.notes)
    ? data.notes.map(sanitizeNote).filter(function(item) { return item.analysis; }).slice(0, 4)
    : [];

  return {
    blocks: prepareBlocksForRender(blocks),
    notes: notes,
    overallConfidence: normalizeConfidence(data && data.overallConfidence),
    summary: String((data && data.summary) || "").trim()
  };
}

function buildUploadImage(canvas, maxSide) {
  const srcW = canvas.width;
  const srcH = canvas.height;
  const maxCurrent = Math.max(srcW, srcH);
  const scale = maxCurrent > maxSide ? maxSide / maxCurrent : 1;

  const targetW = Math.max(1, Math.round(srcW * scale));
  const targetH = Math.max(1, Math.round(srcH * scale));

  const tempCanvas = document.createElement("canvas");
  tempCanvas.width = targetW;
  tempCanvas.height = targetH;

  const ctx = tempCanvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(canvas, 0, 0, targetW, targetH);

  return tempCanvas.toDataURL("image/jpeg", 0.72);
}

function getConfig() {
  return {
    apiKey: String(arkKeyInput.value || "").trim(),
    model: String(modelNameInput.value || "").trim(),
    url: String(baseUrlInput.value || "").trim()
  };
}

function resetStats() {
  state.stats = {
    totalPages: 0,
    runningPages: 0,
    donePages: 0,
    successPages: 0,
    failedPages: 0,
    cacheHits: 0,
    finishedAttempts: 0,
    totalAttempts: 0
  };
  updateMetrics();
}

function updateMetrics() {
  metricTotal.textContent = String(state.stats.totalPages || 0);
  metricRunning.textContent = String(state.stats.runningPages || 0);
  metricDone.textContent = String(state.stats.donePages || 0);
  metricSuccess.textContent = String(state.stats.successPages || 0);
  metricFailed.textContent = String(state.stats.failedPages || 0);
  metricAttempts.textContent = String(state.stats.finishedAttempts || 0) + (state.stats.totalAttempts ? "/" + state.stats.totalAttempts : "");
  metricCacheHits.textContent = String(state.stats.cacheHits || 0);

  progressText.textContent =
    "页进度 " + state.stats.donePages + "/" + state.stats.totalPages +
    " · 成功 " + state.stats.successPages +
    " · 失败 " + state.stats.failedPages +
    " · 缓存命中 " + state.stats.cacheHits +
    " · 请求 " + state.stats.finishedAttempts + "/" + state.stats.totalAttempts;
}

function markAttemptFinished() {
  state.stats.finishedAttempts += 1;
  updateMetrics();
}

async function requestArkChat(messageContent, options) {
  const cfg = getConfig();

  if (!cfg.apiKey) throw new Error("请先填写火山方舟 API Key。");
  if (!cfg.model) throw new Error("请先填写模型 / 推理接入点 ID。");
  if (!cfg.url) throw new Error("请先填写 Base URL。");

  const maxRetries = (options && options.maxRetries) || 3;
  let lastError = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const response = await fetch(cfg.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + cfg.apiKey
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: options && options.temperature !== undefined ? options.temperature : 0.12,
        messages: [
          {
            role: "user",
            content: messageContent
          }
        ]
      })
    });

    if (response.status === 503) {
      lastError = new Error("火山方舟当前繁忙（503）。");
      if (attempt < maxRetries) {
        await sleep(1600 * attempt);
        continue;
      }
    }

    if (response.status === 429) {
      const text = await response.text();
      throw new Error("火山方舟 API 错误：429 " + text);
    }

    if (!response.ok) {
      const text = await response.text();
      throw new Error("火山方舟 API 错误：" + response.status + " " + text);
    }

    const data = await response.json();
    const text = (((data || {}).choices || [])[0]?.message?.content || "").trim();

    if (!text) {
      throw new Error("模型未返回有效内容。");
    }

    return text;
  }

  throw lastError || new Error("火山方舟请求失败。");
}

async function testConnection() {
  try {
    progressText.textContent = "测试中";
    setStatus("正在测试火山方舟连接...");
    const text = await requestArkChat(
      [{ type: "text", text: "请只回复：连接成功" }],
      { maxRetries: 1, temperature: 0 }
    );
    setStatus("火山方舟连接测试成功：" + text, "ok");
    progressText.textContent = "连接成功";
  } catch (error) {
    const extra = error && error.message === "Failed to fetch"
      ? "\n常见原因：1）Base URL 填错；2）地址中有多余空格 / 重复 https://；3）接入点不支持当前请求格式；4）网络或浏览器拦截。"
      : "";
    setStatus("火山方舟连接测试失败：" + error.message + extra, "error");
    progressText.textContent = "连接失败";
  }
}

async function renderPdfPage(pdf, pageNumber) {
  const page = await pdf.getPage(pageNumber);

  const viewport = page.getViewport({ scale: 1.15 });
  const canvas = document.createElement("canvas");
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  await page.render({
    canvasContext: context,
    viewport: viewport
  }).promise;

  const exportViewport = page.getViewport({ scale: 2.4 });
  const exportCanvas = document.createElement("canvas");
  exportCanvas.width = exportViewport.width;
  exportCanvas.height = exportViewport.height;
  const exportContext = exportCanvas.getContext("2d", { willReadFrequently: true });
  await page.render({
    canvasContext: exportContext,
    viewport: exportViewport
  }).promise;

  const card = document.createElement("div");
  card.className = "page-card";
  card.innerHTML =
    '<div class="page-title">第 ' + pageNumber + ' 页</div>' +
    '<div class="page-inner"></div>';

  const inner = card.querySelector(".page-inner");
  const showCanvas = document.createElement("canvas");
  showCanvas.width = canvas.width;
  showCanvas.height = canvas.height;
  const showCtx = showCanvas.getContext("2d");
  showCtx.drawImage(canvas, 0, 0);
  showCanvas.className = "fit-canvas";
  inner.appendChild(showCanvas);
  pdfViewer.appendChild(card);

  return {
    pageNumber: pageNumber,
    canvas: canvas,
    exportCanvas: exportCanvas,
    pageHash: computePageHash(canvas),
    imageDataUrl: canvas.toDataURL("image/png"),
    exportImageDataUrl: exportCanvas.toDataURL("image/png"),
    blocks: [],
    notes: [],
    overallConfidence: "中",
    summary: "",
    status: "pending",
    error: "",
    resultElement: null,
    badgeElement: null,
    requestCount: 0,
    requestSuccessCount: 0
  };
}

function createPageResultPlaceholder(pageObj) {
  const card = document.createElement("div");
  card.className = "page-card";
  card.id = "translated-page-" + pageObj.pageNumber;
  card.innerHTML =
    '<div class="page-title">' +
      '<span>第 ' + pageObj.pageNumber + ' 页（中文页面）</span>' +
      '<span class="badge warn">等待处理</span>' +
    '</div>' +
    '<div class="page-inner">' +
      '<div class="placeholder">已创建占位，等待进入处理队列。</div>' +
    '</div>';

  const title = card.querySelector(".page-title");
  pageObj.badgeElement = title.querySelector(".badge");
  pageObj.resultElement = card.querySelector(".page-inner");
  resultViewer.appendChild(card);
}

function setPageBadge(pageObj, text, type) {
  if (!pageObj.badgeElement) return;
  pageObj.badgeElement.className = "badge" + (type ? (" " + type) : "");
  pageObj.badgeElement.textContent = text;
}

function renderPageRunning(pageObj, message) {
  setPageBadge(pageObj, "处理中", "warn");
  pageObj.resultElement.innerHTML =
    '<div class="placeholder">' + escapeHtml(message) + '</div>';
}

function renderNotes(notes, overallConfidence) {
  if (!notes || !notes.length) return "";
  const items = notes.map(function(note) {
    return (
      '<div class="note-item">' +
        '<div class="note-top">' +
          '<span>' + escapeHtml(note.dimension) + '</span>' +
          '<span>置信度：' + escapeHtml(note.confidence) + '</span>' +
        '</div>' +
        '<div class="note-analysis">' + escapeHtml(note.analysis) + '</div>' +
      '</div>'
    );
  }).join("");

  return (
    '<div class="notes-wrap">' +
      '<div class="notes-head">' +
        '<div class="notes-title">AI 建议 / 注释（多维度分析）</div>' +
        '<span class="badge">整体置信度：' + escapeHtml(overallConfidence || "中") + '</span>' +
      '</div>' +
      '<div class="notes-list">' + items + '</div>' +
    '</div>'
  );
}


function splitLongTextBlocks(blocks) {
  const result = [];
  (blocks || []).forEach(function(block) {
    const text = String(block.text || "").trim();
    if (!text) return;

    const hasManyChars = text.length > 90;
    const hasTallBox = Number(block.h || 0) > 80;
    if (!(hasManyChars && hasTallBox)) {
      result.push(block);
      return;
    }

    let parts = text
      .split(/(?<=[。！？；.!?;])/)
      .map(function(t) { return t.trim(); })
      .filter(Boolean);

    if (parts.length < 2) {
      parts = text
        .split(/(?<=,|，|、|:|：)/)
        .map(function(t) { return t.trim(); })
        .filter(Boolean);
    }

    if (parts.length < 2) {
      result.push(block);
      return;
    }

    const maxParts = Math.min(3, parts.length);
    const unitH = Math.max(24, Math.floor(Number(block.h || 0) / maxParts));

    for (let i = 0; i < maxParts; i++) {
      result.push({
        ...block,
        y: clampNumber(Number(block.y || 0) + i * unitH, 0, 1000, Number(block.y || 0)),
        h: clampNumber(unitH - 4, 18, 1000, unitH - 4),
        text: parts[i]
      });
    }
  });
  return result;
}

function getRect(el) {
  return {
    left: el.offsetLeft,
    top: el.offsetTop,
    width: el.offsetWidth,
    height: el.offsetHeight,
    right: el.offsetLeft + el.offsetWidth,
    bottom: el.offsetTop + el.offsetHeight
  };
}

function getOverlapAreaRect(a, b) {
  const overlapW = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const overlapH = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return overlapW * overlapH;
}

function avoidOverlayCollisions(stage) {
  if (!stage) return;
  const items = Array.from(stage.querySelectorAll(".translated-overlay"));
  if (!items.length) return;

  items.sort(function(a, b) {
    return (a.offsetTop - b.offsetTop) || (a.offsetLeft - b.offsetLeft);
  });

  const stageHeight = stage.clientHeight;
  const gap = 8;

  for (let i = 0; i < items.length; i++) {
    const current = items[i];
    let currentRect = getRect(current);

    for (let j = 0; j < i; j++) {
      const prev = items[j];
      const prevRect = getRect(prev);
      const overlap = getOverlapAreaRect(prevRect, currentRect);
      const minArea = Math.max(1, Math.min(prevRect.width * prevRect.height, currentRect.width * currentRect.height));

      if (overlap > minArea * 0.12 || currentRect.top < prevRect.bottom + gap && currentRect.bottom > prevRect.top) {
        const nextTop = prevRect.bottom + gap;
        if (nextTop + currentRect.height <= stageHeight) {
          current.style.top = nextTop + "px";
          currentRect = getRect(current);
        } else {
          optimizeOverlayElement(current);
          currentRect = getRect(current);
          const retriedTop = Math.min(stageHeight - currentRect.height, prevRect.bottom + gap);
          if (retriedTop >= 0) {
            current.style.top = retriedTop + "px";
            currentRect = getRect(current);
          }
        }
      }
    }
  }
}

function rerunOverlayOptimization(stage) {
  if (!stage) return;
  const items = Array.from(stage.querySelectorAll(".translated-overlay"));
  items.forEach(optimizeOverlayElement);
  avoidOverlayCollisions(stage);
  items.forEach(optimizeOverlayElement);
  avoidOverlayCollisions(stage);
  items.forEach(optimizeOverlayElement);
}

function optimizeOverlayElement(div) {
  if (!div) return;
  let fontSize = Number(div.dataset.baseFont || parseFloat(div.style.fontSize) || 16);
  fontSize = Math.max(12, Math.min(30, fontSize));
  div.style.fontSize = fontSize + "px";
  div.style.lineHeight = fontSize >= 18 ? "1.52" : "1.48";
  div.style.fontWeight = fontSize >= 20 ? "700" : (fontSize >= 15 ? "600" : "500");
  div.style.color = "#111827";
  div.style.background = "rgba(255,255,255,0.94)";
  div.style.zIndex = "2";

  const originalHeight = div.clientHeight || parseFloat(div.style.height) || 0;
  const textLen = (div.textContent || "").trim().length;
  const heightMultiplier = textLen > 140 ? 3.0 : (textLen > 90 ? 2.6 : 2.2);
  const maxHeight = Math.max(originalHeight, originalHeight * heightMultiplier);

  let guard = 0;
  while (guard < 28 && (div.scrollHeight > div.clientHeight + 2 || div.scrollWidth > div.clientWidth + 2)) {
    const tooTall = div.scrollHeight > div.clientHeight + 2;
    if (tooTall && div.clientHeight < maxHeight) {
      const step = textLen > 120 ? 14 : 12;
      const nextHeight = Math.min(maxHeight, div.clientHeight + step);
      div.style.height = nextHeight + "px";
    } else {
      fontSize -= 0.45;
      if (fontSize <= 11.5) {
        fontSize = 11.5;
        div.style.fontSize = fontSize + "px";
        break;
      }
      div.style.fontSize = fontSize + "px";
      div.style.lineHeight = fontSize >= 18 ? "1.52" : "1.48";
      div.style.fontWeight = fontSize >= 20 ? "700" : (fontSize >= 15 ? "600" : "500");
    }
    guard += 1;
  }

  div.style.fontSize = Math.max(11.5, fontSize) + "px";
  div.style.lineHeight = fontSize >= 18 ? "1.52" : "1.48";
}


function optimizeTranslatedStage(stage) {
  if (!stage) return;
  Array.from(stage.querySelectorAll('.translated-overlay')).forEach(optimizeOverlayElement);
}

function renderPageSuccess(pageObj, meta) {
  setPageBadge(pageObj, "完成", "ok");
  const stage = document.createElement("div");
  stage.className = "translated-stage";
  stage.style.aspectRatio = pageObj.canvas.width + " / " + pageObj.canvas.height;

  const bg = document.createElement("img");
  bg.className = "translated-bg";
  bg.src = pageObj.imageDataUrl;
  stage.appendChild(bg);

  const renderBlocks = splitLongTextBlocks(pageObj.blocks || []);

  renderBlocks.forEach(function(block) {
    const div = document.createElement("div");
    div.className = "translated-overlay";
    div.textContent = block.text || "";

    const x = Number(block.x || 0);
    const y = Number(block.y || 0);
    const w = Number(block.w || 0);
    const h = Number(block.h || 0);
    const fontSize = estimateReadableFont(block);

    div.style.left = (x / 1000 * 100) + "%";
    div.style.top = (y / 1000 * 100) + "%";
    div.style.width = Math.max(1.2, w / 1000 * 100) + "%";
    div.style.height = Math.max(1.0, h / 1000 * 100) + "%";
    div.style.fontSize = fontSize + "px";
    div.style.textAlign = ["left", "center", "right"].includes(block.align) ? block.align : "left";
    div.style.background = "rgba(255,255,255,0.94)";
    div.style.color = "#111827";
    div.style.zIndex = "2";
    div.style.fontWeight = fontSize >= 20 ? "700" : (fontSize >= 15 ? "600" : "500");
    div.dataset.baseFont = String(fontSize);

    stage.appendChild(div);
  });

  const metaHtml =
    '<div class="placeholder" style="margin-bottom:12px; background:#f8fafc; border-style:solid; color:#475569;">' +
      '本页并发请求：' + escapeHtml(String(meta.requestCount)) + ' 次；' +
      '成功返回：' + escapeHtml(String(meta.successCount)) + ' 次；' +
      (String(meta.winnerIndex) === "缓存命中" ? '缓存状态：已命中历史缓存；' : ('选中结果：第 ' + escapeHtml(String(meta.winnerIndex)) + ' 次返回；')) +
      '整体置信度：' + escapeHtml(pageObj.overallConfidence || "中") +
      (pageObj.pageSummary ? ('；本页摘要：' + escapeHtml(pageObj.pageSummary)) : '') +
    '</div>';

  pageObj.resultElement.innerHTML = "";
  pageObj.resultElement.insertAdjacentHTML("beforeend", metaHtml);
  pageObj.resultElement.appendChild(stage);
  const notesHtml = renderNotes(pageObj.notes || [], pageObj.overallConfidence);
  if (notesHtml) pageObj.resultElement.insertAdjacentHTML("beforeend", notesHtml);

  requestAnimationFrame(function() { rerunOverlayOptimization(stage); });
  setTimeout(function() { rerunOverlayOptimization(stage); }, 80);
  setTimeout(function() { rerunOverlayOptimization(stage); }, 180);
}

function renderPageFailure(pageObj, message) {
  setPageBadge(pageObj, "失败", "error");
  pageObj.resultElement.innerHTML =
    '<div class="error-box">本页处理失败，但不会影响其他页面继续执行。<br />失败原因：' +
    escapeHtml(message) +
    '</div>';
}

function getAttemptPromptVariant(attemptIndex) {
  const variants = [
    [
      "请优先保证 block 贴合标题、段落、列表和步骤卡片，不要把大片留白包进文字框。",
      "如果页面有流程卡片或编号步骤，请分别输出较小且贴合的小块。"
    ],
    [
      "如果页面是多栏结构，请按左右栏分别识别，并保持各栏中的文字块更紧凑。",
      "对于并列说明区域，优先拆分为多个块，不要跨列合并。"
    ],
    [
      "如果页面中有表格、字段列表、表单区域，请按行或字段分组输出。",
      "避免生成覆盖整个表格大区域的单一大白块。"
    ],
    [
      "如果页面中有插图、截图、界面示意图，请只覆盖图中的文字附近区域。",
      "不要把截图背景或插图主体大面积包入文本框。"
    ],
    [
      "请偏向保守输出：宁可多几个较小文本块，也不要生成过大的块。",
      "尤其避免宽度超过页面 70% 且高度过大的文本框。"
    ],
    [
      "请优先提高中文翻译准确性与阅读顺序一致性。",
      "在版面允许的情况下，让标题字号略大于正文。"
    ]
  ];
  return variants[(attemptIndex - 1) % variants.length];
}

function buildAttemptPrompt(attemptIndex) {
  const variant = getAttemptPromptVariant(attemptIndex);
  return [
    "你是一名电商运营文档页面翻译排版助手。",
    "页面原文可能是韩语、日语或英语，请统一翻译成简体中文。",
    "请阅读这张文档页面图片，并一次性完成以下任务：",
    "1. 提取页面中的文字块；",
    "2. 直接翻译成简体中文，不要保留韩文、日文或英文原文；",
    "3. 输出 2 到 4 条 AI 建议 / 注释，并覆盖不同维度，例如：流程理解、操作风险、填写规范、注意事项、结构总结；",
    "4. 每条 AI 注释都要给出 confidence，值只能是 高 / 中 / 低；",
    "5. 输出一个 overallConfidence，值只能是 高 / 中 / 低；",
    "6. 输出一个 pageSummary，简要概括本页；",
    "7. 只返回合法 JSON，不要输出解释。",
    "8. 输出的坐标框必须紧贴原页面中的文字区域，尽量避免出现大面积白底覆盖。",
    "9. 宁可拆成多个较小 block，也不要把整块留白、插图或大区域背景包进同一个 block。",
    "10. 页面中的插图、截图、背景图片、色块与装饰元素要保留，不要用大白块覆盖它们。",
    "11. 本次额外要求：",
    "   - " + variant[0],
    "   - " + variant[1],
    "返回格式必须严格如下：",
    "{",
    '  "blocks": [',
    "    {",
    '      "x": 0,',
    '      "y": 0,',
    '      "w": 0,',
    '      "h": 0,',
    '      "text": "中文内容",',
    '      "fontSize": 16,',
    '      "align": "left"',
    "    }",
    "  ],",
    '  "notes": [',
    '    {"dimension": "流程理解", "analysis": "中文分析", "confidence": "高"}',
    "  ],",
    '  "overallConfidence": "中",',
    '  "pageSummary": "一句话总结本页内容"',
    "}",
    "规则：",
    "1. x、y、w、h 使用 0 到 1000 的归一化坐标；",
    "2. text 必须尽量是简体中文；",
    "3. align 只允许 left、center、right；",
    "4. 将相邻的短句适度合并，但不要为了合并而生成过大的覆盖块；",
    "5. 忽略纯装饰图形，且不要为纯装饰图形生成文本框；",
    "6. 不要描述图片内容，只处理文字；",
    "7. notes 必须是中文，至少覆盖 2 个不同分析维度；",
    "8. 输出必须能被 JSON.parse 正常解析；",
    "9. 绝对不要输出 Markdown 代码块。"
  ].join("\n");
}

async function analyzeTranslateAndAnnotatePageOnce(pageObj, attemptIndex) {
  const imageDataUrl = buildUploadImage(pageObj.canvas, 1100);
  const prompt = buildAttemptPrompt(attemptIndex);

  const raw = await requestArkChat(
    [
      { type: "text", text: prompt },
      { type: "image_url", image_url: { url: imageDataUrl } }
    ],
    { maxRetries: 3, temperature: 0.12 }
  );

  const normalized = normalizeModelResponse(raw);
  let data;
  try {
    data = JSON.parse(normalized);
  } catch (error) {
    throw new Error("第 " + attemptIndex + " 次返回 JSON 无法解析：" + normalized.slice(0, 280));
  }

  const result = sanitizeResult(data);
  const hangulCount = result.blocks.reduce(function(sum, block) {
    return sum + (containsHangul(block.text) ? 1 : 0);
  }, 0);

  return {
    ...result,
    attemptIndex,
    hangulCount
  };
}

function rectOverlapArea(a, b) {
  const ax2 = a.x + a.w;
  const ay2 = a.y + a.h;
  const bx2 = b.x + b.w;
  const by2 = b.y + b.h;
  const overlapW = Math.max(0, Math.min(ax2, bx2) - Math.max(a.x, b.x));
  const overlapH = Math.max(0, Math.min(ay2, by2) - Math.max(a.y, b.y));
  return overlapW * overlapH;
}

function overlapPenalty(blocks) {
  let penalty = 0;
  for (let i = 0; i < blocks.length; i++) {
    for (let j = i + 1; j < blocks.length; j++) {
      const area = rectOverlapArea(blocks[i], blocks[j]);
      if (area > 4000) penalty += area / 1800;
    }
  }
  return penalty;
}

function getColumnCount(blocks) {
  const centers = blocks
    .filter(function(b) { return b.w > 40; })
    .map(function(b) { return b.x + b.w / 2; })
    .sort(function(a, b) { return a - b; });

  if (centers.length < 2) return 1;

  const clusters = [];
  centers.forEach(function(c) {
    let found = false;
    for (let i = 0; i < clusters.length; i++) {
      if (Math.abs(clusters[i] - c) < 120) {
        clusters[i] = (clusters[i] + c) / 2;
        found = true;
        break;
      }
    }
    if (!found) clusters.push(c);
  });

  return Math.min(3, clusters.length);
}

function layoutTypeScore(result) {
  const blocks = result.blocks || [];
  if (!blocks.length) return 0;

  const widths = blocks.map(function(b) { return b.w; });
  const heights = blocks.map(function(b) { return b.h; });
  const avgW = widths.reduce((a, b) => a + b, 0) / widths.length;
  const avgH = heights.reduce((a, b) => a + b, 0) / heights.length;
  const columnCount = getColumnCount(blocks);

  let score = 0;
  if (columnCount >= 2) score += 10;
  if (avgW < 420) score += 8;
  if (avgH < 180) score += 8;

  const wideHuge = blocks.filter(function(b) { return b.w > 720 && b.h > 220; }).length;
  score -= wideHuge * 18;

  const stepLike = blocks.filter(function(b) { return b.h < 120 && b.w > 120 && b.w < 420; }).length;
  score += Math.min(10, stepLike * 2);

  return score;
}

function scoreResult(result) {
  const blockCount = (result.blocks || []).length;
  const noteCount = (result.notes || []).length;
  const diversityCount = new Set((result.notes || []).map(function(note) {
    return note.dimension;
  })).size;

  const totalArea = (result.blocks || []).reduce(function(sum, block) {
    return sum + ((Number(block.w) || 0) * (Number(block.h) || 0));
  }, 0);

  const oversizedPenalty = (result.blocks || []).reduce(function(sum, block) {
    const w = Number(block.w || 0);
    const h = Number(block.h || 0);
    let penalty = 0;
    if (w > 700) penalty += 10;
    if (h > 500) penalty += 10;
    if (w * h > 180000) penalty += 18;
    return sum + penalty;
  }, 0);

  const textLength = (result.blocks || []).reduce(function(sum, block) {
    return sum + String(block.text || "").length;
  }, 0);

  const tooTinyPenalty = (result.blocks || []).reduce(function(sum, block) {
    const w = Number(block.w || 0);
    const h = Number(block.h || 0);
    return sum + ((w < 30 || h < 16) ? 4 : 0);
  }, 0);

  return (
    blockCount * 6 +
    noteCount * 10 +
    diversityCount * 6 +
    Math.min(24, textLength / 40) +
    confidenceScore(result.overallConfidence) +
    layoutTypeScore(result) -
    result.hangulCount * 40 -
    oversizedPenalty -
    overlapPenalty(result.blocks || []) -
    tooTinyPenalty -
    Math.max(0, totalArea - 470000) / 20000
  );
}

function chooseBestResult(results) {
  const sorted = results.slice().sort(function(a, b) {
    return scoreResult(b) - scoreResult(a);
  });
  return sorted[0] || null;
}

async function processPage(pageObj, requestCount) {
  const cfg = getConfig();
  const cacheKey = (cfg.model || "model") + "::" + (pageObj.pageHash || computePageHash(pageObj.canvas));
  const cached = safeGetCache(cacheKey);

  if (cached && Array.isArray(cached.blocks) && cached.blocks.length) {
    pageObj.blocks = cached.blocks;
    pageObj.notes = cached.notes || [];
    pageObj.overallConfidence = cached.overallConfidence || "中";
    pageObj.summary = cached.summary || "";
    pageObj.status = "done";
    pageObj.requestCount = 0;
    pageObj.requestSuccessCount = 0;
    state.stats.donePages += 1;
    state.stats.successPages += 1;
    state.stats.cacheHits += 1;
    updateMetrics();
    setStatus("命中缓存：第 " + pageObj.pageNumber + " 页已直接复用历史结果，本页不再消耗 token。", "ok");
    renderPageSuccess(pageObj, {
      requestCount: 0,
      successCount: 0,
      winnerIndex: "缓存命中"
    });
    return;
  }

  pageObj.status = "running";
  state.stats.runningPages += 1;
  updateMetrics();
  renderPageRunning(pageObj, "本页已进入并发处理：将同时发起 " + requestCount + " 次请求，并自动择优。即使某次请求失败，也不会影响其余请求与其他页面。\n\n当前页码：第 " + pageObj.pageNumber + " 页");

  const tasks = Array.from({ length: requestCount }, function(_, index) {
    return analyzeTranslateAndAnnotatePageOnce(pageObj, index + 1)
      .then(function(result) {
        markAttemptFinished();
        return { status: "fulfilled", value: result };
      })
      .catch(function(error) {
        markAttemptFinished();
        return { status: "rejected", reason: error };
      });
  });

  const settled = await Promise.all(tasks);
  const successes = settled.filter(function(item) { return item.status === "fulfilled"; }).map(function(item) { return item.value; });
  const failures = settled.filter(function(item) { return item.status === "rejected"; }).map(function(item) { return item.reason; });

  state.stats.runningPages -= 1;
  state.stats.donePages += 1;

  if (!successes.length) {
    state.stats.failedPages += 1;
    updateMetrics();
    const reason = failures[0] && failures[0].message ? failures[0].message : "未知错误";
    pageObj.status = "failed";
    pageObj.error = reason;
    renderPageFailure(pageObj, reason);
    return;
  }

  const best = chooseBestResult(successes);
  pageObj.blocks = best.blocks;
  pageObj.notes = best.notes;
  pageObj.overallConfidence = best.overallConfidence;
  pageObj.summary = best.summary;
  pageObj.status = "done";
  pageObj.requestCount = requestCount;
  pageObj.requestSuccessCount = successes.length;
  pageObj.error = failures.length ? (failures[0].message || "部分请求失败") : "";

  safeSetCache(cacheKey, {
    blocks: pageObj.blocks,
    notes: pageObj.notes,
    overallConfidence: pageObj.overallConfidence,
    summary: pageObj.summary
  });

  state.stats.successPages += 1;
  updateMetrics();
  renderPageSuccess(pageObj, {
    requestCount,
    successCount: successes.length,
    winnerIndex: best.attemptIndex
  });
}

async function runPagesWithConcurrency(pages, pageConcurrency, requestCount) {
  let cursor = 0;

  async function worker(workerId) {
    while (true) {
      const currentIndex = cursor;
      cursor += 1;
      if (currentIndex >= pages.length) break;
      const pageObj = pages[currentIndex];
      setStatus(
        "正在处理中：第 " + pageObj.pageNumber + " 页已分配给工作线程 " + workerId + "；每页请求数为 " + requestCount + "，页面并发数为 " + pageConcurrency + "。",
        "warn"
      );
      try {
        await processPage(pageObj, requestCount);
      } catch (error) {
        state.stats.runningPages = Math.max(0, state.stats.runningPages - 1);
        state.stats.donePages += 1;
        state.stats.failedPages += 1;
        updateMetrics();
        renderPageFailure(pageObj, error.message || "未知错误");
      }
    }
  }

  await Promise.all(Array.from({ length: pageConcurrency }, function(_, index) {
    return worker(index + 1);
  }));
}


async function generateDocumentAnalysis() {
  state.documentAnalysis = null;
}

function renderDocumentAnalysisCard() {
}

function getExportRect(el) {
  return {
    left: el.offsetLeft,
    top: el.offsetTop,
    width: el.offsetWidth,
    height: el.offsetHeight,
    right: el.offsetLeft + el.offsetWidth,
    bottom: el.offsetTop + el.offsetHeight
  };
}

function getExportOverlapArea(a, b) {
  const overlapW = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const overlapH = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return overlapW * overlapH;
}

function optimizeExportOverlayElement(el) {
  if (!el) return;
  let size = Number(el.dataset.baseFont || parseFloat(el.style.fontSize) || 16);
  size = Math.max(11.5, Math.min(30, size));
  el.style.fontSize = size + "px";
  el.style.lineHeight = size >= 18 ? "1.54" : "1.5";
  const originalHeight = el.clientHeight || parseFloat(el.style.height) || 0;
  const textLen = (el.textContent || "").trim().length;
  const heightMultiplier = textLen > 140 ? 3.2 : (textLen > 90 ? 2.8 : 2.4);
  const maxHeight = Math.max(originalHeight, originalHeight * heightMultiplier);
  let guard = 0;
  while (guard < 32 && (el.scrollHeight > el.clientHeight + 2 || el.scrollWidth > el.clientWidth + 2)) {
    if (el.scrollHeight > el.clientHeight + 2 && el.clientHeight < maxHeight) {
      const step = textLen > 120 ? 16 : 14;
      el.style.height = Math.min(maxHeight, el.clientHeight + step) + "px";
    } else {
      size -= 0.4;
      if (size <= 11) {
        size = 11;
        break;
      }
      el.style.fontSize = size + "px";
      el.style.lineHeight = size >= 18 ? "1.54" : "1.5";
    }
    guard += 1;
  }
  el.style.fontSize = Math.max(11, size) + "px";
}

function avoidExportOverlayCollisions(stage) {
  if (!stage) return;
  const items = Array.from(stage.querySelectorAll(".exp-overlay"));
  items.sort(function(a, b) {
    return (a.offsetTop - b.offsetTop) || (a.offsetLeft - b.offsetLeft);
  });
  const stageHeight = stage.clientHeight;
  const gap = 10;
  for (let i = 0; i < items.length; i++) {
    let current = items[i];
    let currentRect = getExportRect(current);
    for (let j = 0; j < i; j++) {
      const prev = items[j];
      const prevRect = getExportRect(prev);
      const overlap = getExportOverlapArea(prevRect, currentRect);
      const minArea = Math.max(1, Math.min(prevRect.width * prevRect.height, currentRect.width * currentRect.height));
      if (overlap > minArea * 0.10 || currentRect.top < prevRect.bottom + gap && currentRect.bottom > prevRect.top) {
        const nextTop = prevRect.bottom + gap;
        if (nextTop + currentRect.height <= stageHeight) {
          current.style.top = nextTop + "px";
          currentRect = getExportRect(current);
        } else {
          optimizeExportOverlayElement(current);
          currentRect = getExportRect(current);
          const retriedTop = Math.min(stageHeight - currentRect.height, prevRect.bottom + gap);
          if (retriedTop >= 0) {
            current.style.top = retriedTop + "px";
            currentRect = getExportRect(current);
          }
        }
      }
    }
  }
}

function rerunExportOverlayOptimization(root) {
  if (!root) return;
  const stages = Array.from(root.querySelectorAll(".exp-stage"));
  stages.forEach(function(stage) {
    const items = Array.from(stage.querySelectorAll(".exp-overlay"));
    items.forEach(optimizeExportOverlayElement);
    avoidExportOverlayCollisions(stage);
    items.forEach(optimizeExportOverlayElement);
    avoidExportOverlayCollisions(stage);
    items.forEach(optimizeExportOverlayElement);
  });
}

function buildInlineOverlayStyle(block) {
  const x = Number(block.x || 0);
  const y = Number(block.y || 0);
  const w = Number(block.w || 0);
  const h = Number(block.h || 0);
  const fontSize = estimateReadableFont(block);
  const align = ["left", "center", "right"].includes(block.align) ? block.align : "left";

  return [
    'position:absolute',
    'left:' + (x / 1000 * 100) + '%',
    'top:' + (y / 1000 * 100) + '%',
    'width:' + Math.max(1.2, w / 1000 * 100) + '%',
    'height:' + Math.max(1.0, h / 1000 * 100) + '%',
    'padding:5px 7px',
    'border-radius:6px',
    'background:rgba(255,255,255,0.96)',
    'color:#111827',
    'line-height:1.42',
    'white-space:pre-wrap',
    'word-break:break-word',
    'overflow-wrap:anywhere',
    'overflow:hidden',
    'box-sizing:border-box',
    'box-shadow:0 1px 3px rgba(0,0,0,0.06)',
    'border:1px solid rgba(148,163,184,0.22)',
    'font-size:' + fontSize + 'px',
    'text-align:' + align
  ].join(';');
}

function buildExportPageSectionHtml(pageObj) {
  const statusText = pageObj.status === 'done' ? '已完成' : '失败';
  const exportBlocks = splitLongTextBlocks(pageObj.blocks || []);
  const blocksHtml = exportBlocks.map(function(block) {
    return '<div class="exp-overlay" data-base-font="' + escapeHtml(String(estimateReadableFont(block))) + '" style="' + buildInlineOverlayStyle(block) + '">' + escapeHtml(block.text || '') + '</div>';
  }).join('');

  const notesHtml = (pageObj.notes || []).length
    ? '<div class="exp-notes">' +
        '<div class="exp-notes-head">' +
          '<div class="exp-notes-title">AI 建议 / 注释（多维度分析）</div>' +
          '<div class="exp-pill">整体置信度：' + escapeHtml(pageObj.overallConfidence || '中') + '</div>' +
        '</div>' +
        (pageObj.notes || []).map(function(note) {
          return '<div class="exp-note-item">' +
            '<div class="exp-note-top"><span>' + escapeHtml(note.dimension) + '</span><span>置信度：' + escapeHtml(note.confidence) + '</span></div>' +
            '<div class="exp-note-analysis">' + escapeHtml(note.analysis) + '</div>' +
          '</div>';
        }).join('') +
      '</div>'
    : '';

  return (
    '<section class="export-page">' +
      '<div class="exp-head">' +
        '<div class="exp-head-left">第 ' + pageObj.pageNumber + ' 页</div>' +
        '<div class="exp-head-right">状态：' + statusText + '</div>' +
      '</div>' +
      (pageObj.status === 'done'
        ? '<div class="exp-summary">本页并发请求：' + pageObj.requestCount + ' 次；成功返回：' + pageObj.requestSuccessCount + ' 次；整体置信度：' + escapeHtml(pageObj.overallConfidence || '中') + (pageObj.summary ? ('；摘要：' + escapeHtml(pageObj.summary)) : '') + '</div>' +
          '<div class="exp-grid">' +
            '<div class="exp-panel exp-panel-original">' +
              '<div class="exp-panel-title">PDF 原文预览（高清）</div>' +
              '<div class="exp-original-wrap"><img src="' + (pageObj.exportImageDataUrl || pageObj.imageDataUrl) + '" class="exp-original-img" /></div>' +
            '</div>' +
            '<div class="exp-panel exp-panel-translated">' +
              '<div class="exp-panel-title">中文页面结果</div>' +
              '<div class="exp-stage" style="aspect-ratio:' + pageObj.exportCanvas.width + '/' + pageObj.exportCanvas.height + ';">' +
                '<img src="' + (pageObj.exportImageDataUrl || pageObj.imageDataUrl) + '" class="exp-bg" />' +
                blocksHtml +
              '</div>' +
            '</div>' +
          '</div>' +
          notesHtml
        : '<div class="exp-error">失败原因：' + escapeHtml(pageObj.error || '未知错误') + '</div>') +
    '</section>'
  );
}

function getExportStyles() {
  return `
    body { font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif; background:#f8fafc; color:#111827; margin:0; }
    .export-root { max-width:1600px; margin:0 auto; padding:30px; }
    .export-title { margin:0 0 8px; font-size:30px; }
    .export-subtitle { margin:0 0 24px; color:#6b7280; font-size:14px; line-height:1.75; }
    .export-page { margin-bottom:26px; background:#fff; border:1px solid #e5e7eb; border-radius:18px; box-shadow:0 8px 22px rgba(15,23,42,0.06); overflow:hidden; }
    .exp-head { display:flex; justify-content:space-between; gap:12px; align-items:center; padding:12px 16px; border-bottom:1px solid #e5e7eb; background:#f8fafb; color:#475569; font-size:13px; }
    .exp-summary { margin:16px; padding:12px 14px; background:#f8fafc; border:1px solid #e5e7eb; border-radius:12px; color:#475569; font-size:13px; line-height:1.7; }
    .exp-grid { display:grid; grid-template-columns:1.08fr 1.22fr; gap:18px; padding:0 16px 16px; align-items:start; }
    .exp-panel { border:1px solid #e5e7eb; border-radius:14px; overflow:hidden; background:#fff; }
    .exp-panel-title { padding:10px 12px; background:#f9fafb; border-bottom:1px solid #e5e7eb; color:#475569; font-size:13px; font-weight:700; }
    .exp-original-wrap { padding:14px; }
    .exp-original-img { display:block; width:100%; height:auto; border-radius:10px; background:#fff; image-rendering:auto; }
    .exp-stage { position:relative; width:calc(100% - 28px); overflow:hidden; background:#fff; border-radius:10px; margin:14px; border:1px solid #e5e7eb; }
    .exp-bg { position:absolute; inset:0; width:100%; height:100%; object-fit:fill; opacity:0.05; filter:saturate(0.8) contrast(0.96); z-index:0; }
    .exp-overlay { position:absolute; backdrop-filter:blur(0.5px); z-index:2; color:#111827; font-weight:500; }
    .exp-notes { margin:0 16px 16px; padding:12px 14px; border:1px solid #fde68a; border-radius:12px; background:#fffbeb; color:#92400e; }
    .exp-notes-head { display:flex; justify-content:space-between; gap:12px; align-items:center; margin-bottom:8px; }
    .exp-notes-title { font-weight:700; font-size:13px; }
    .exp-pill { font-size:12px; font-weight:700; background:#fff7ed; border:1px solid rgba(146,64,14,0.15); padding:4px 8px; border-radius:999px; }
    .exp-note-item { padding:10px 12px; border:1px solid rgba(146,64,14,0.18); border-radius:10px; background:rgba(255,255,255,0.45); margin-bottom:8px; }
    .exp-note-top { display:flex; justify-content:space-between; gap:12px; margin-bottom:4px; font-size:12px; font-weight:700; }
    .exp-note-analysis { font-size:13px; line-height:1.7; }
    .exp-error { margin:16px; padding:12px 14px; border:1px solid rgba(220,38,38,0.25); border-radius:12px; background:rgba(220,38,38,0.06); color:#b91c1c; }
    @media (max-width: 1240px) { .exp-grid { grid-template-columns:1fr; } }
  `;
}

function buildExportDocumentHtml(baseName) {
  const pagesHtml = state.pages.map(buildExportPageSectionHtml).join('');
  const script = `
    (function() {
      function getRect(el) {
        return {
          left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight,
          right: el.offsetLeft + el.offsetWidth, bottom: el.offsetTop + el.offsetHeight
        };
      }
      function overlapArea(a, b) {
        var overlapW = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
        var overlapH = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        return overlapW * overlapH;
      }
      function fitOne(el) {
        var size = Number(el.dataset.baseFont || parseFloat(el.style.fontSize) || 16);
        size = Math.max(11.5, Math.min(28, size));
        el.style.fontSize = size + 'px';
        el.style.lineHeight = size >= 18 ? '1.5' : '1.46';
        var originalHeight = el.clientHeight || parseFloat(el.style.height) || 0;
        var maxHeight = Math.max(originalHeight, originalHeight * 1.8);
        var guard = 0;
        while (guard < 24 && (el.scrollHeight > el.clientHeight + 2 || el.scrollWidth > el.clientWidth + 2)) {
          if (el.scrollHeight > el.clientHeight + 2 && el.clientHeight < maxHeight) {
            el.style.height = Math.min(maxHeight, el.clientHeight + 10) + 'px';
          } else {
            size -= 0.5;
            if (size <= 11.5) { size = 11.5; break; }
            el.style.fontSize = size + 'px';
            el.style.lineHeight = size >= 18 ? '1.5' : '1.46';
          }
          guard++;
        }
      }
      function avoidStage(stage) {
        var items = Array.prototype.slice.call(stage.querySelectorAll('.exp-overlay'));
        items.sort(function(a, b) { return (a.offsetTop - b.offsetTop) || (a.offsetLeft - b.offsetLeft); });
        var stageHeight = stage.clientHeight;
        var gap = 8;
        for (var i = 0; i < items.length; i++) {
          var current = items[i];
          var currentRect = getRect(current);
          for (var j = 0; j < i; j++) {
            var prev = items[j];
            var prevRect = getRect(prev);
            var overlap = overlapArea(prevRect, currentRect);
            var minArea = Math.max(1, Math.min(prevRect.width * prevRect.height, currentRect.width * currentRect.height));
            if (overlap > minArea * 0.15) {
              var nextTop = prevRect.bottom + gap;
              if (nextTop + currentRect.height <= stageHeight) {
                current.style.top = nextTop + 'px';
                currentRect = getRect(current);
              } else {
                fitOne(current);
                currentRect = getRect(current);
              }
            }
          }
        }
      }
      var stages = Array.prototype.slice.call(document.querySelectorAll('.exp-stage'));
      stages.forEach(function(stage) {
        Array.prototype.forEach.call(stage.querySelectorAll('.exp-overlay'), fitOne);
        avoidStage(stage);
        Array.prototype.forEach.call(stage.querySelectorAll('.exp-overlay'), fitOne);
      });
      setTimeout(function() {
        stages.forEach(function(stage) {
          Array.prototype.forEach.call(stage.querySelectorAll('.exp-overlay'), fitOne);
          avoidStage(stage);
        });
      }, 100);
    })();
  `;

  return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>' +
    escapeHtml(baseName) + ' - 完整双栏导出</title><style>' + getExportStyles() + '</style></head><body>' +
    '<div class="export-root">' +
      '<h1 class="export-title">' + escapeHtml(baseName) + ' - 完整双栏导出</h1>' +
      '<div class="export-subtitle">本导出文件同时包含 PDF 原文预览与中文页面结果；已使用高清原文页、导出前二次防重叠，并保留 AI 多维度分析与置信度。</div>' +
      pagesHtml +
    '</div><script>' + script + '<' + '/script></body></html>';
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function exportTranslationHtml() {
  if (!state.pages.length) return;
  const baseName = (pdfInput.files[0] && pdfInput.files[0].name ? pdfInput.files[0].name : 'translated_pdf').replace(/\.pdf$/i, '');
  const html = buildExportDocumentHtml(baseName);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  downloadBlob(blob, baseName + '_原文+中文结果.html');
}

function createExportRootElement(baseName) {
  const wrapper = document.createElement('div');
  wrapper.style.position = 'fixed';
  wrapper.style.left = '-20000px';
  wrapper.style.top = '0';
  wrapper.style.width = '1600px';
  wrapper.style.background = '#f8fafc';
  wrapper.style.zIndex = '-1';
  wrapper.innerHTML = '<style>' + getExportStyles() + '</style>' +
    '<div class="export-root">' +
      '<h1 class="export-title">' + escapeHtml(baseName) + ' - 完整双栏导出</h1>' +
      '<div class="export-subtitle">本导出文件同时包含 PDF 原文预览与中文页面结果；已使用高清原文页、导出前二次防重叠，并保留 AI 多维度分析与置信度。</div>' +
      state.pages.map(buildExportPageSectionHtml).join('') +
    '</div>';
  document.body.appendChild(wrapper);
  rerunExportOverlayOptimization(wrapper);
  return wrapper;
}

async function exportTranslationPdf() {
  if (!state.pages.length) return;
  if (!window.jspdf || !window.jspdf.jsPDF || typeof html2canvas !== 'function') {
    setStatus('导出 PDF 失败：缺少前端导出依赖。', 'error');
    return;
  }

  const baseName = (pdfInput.files[0] && pdfInput.files[0].name ? pdfInput.files[0].name : 'translated_pdf').replace(/\.pdf$/i, '');
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF('p', 'mm', 'a4');
  const pageWidth = 210;
  const pageHeight = 297;
  const margin = 8;
  const usableWidth = pageWidth - margin * 2;
  const usableHeight = pageHeight - margin * 2;

  exportPdfBtn.disabled = true;
  setStatus('正在导出 PDF，请稍候……这一步只消耗本地浏览器性能，不额外消耗模型 token。', 'warn');

  const wrapper = createExportRootElement(baseName);
  try {
    const pages = Array.from(wrapper.querySelectorAll('.export-page'));
    for (let i = 0; i < pages.length; i++) {
      progressText.textContent = '导出 PDF：' + (i + 1) + '/' + pages.length;
      rerunExportOverlayOptimization(pages[i]);
      await new Promise(function(resolve) { setTimeout(resolve, 100); });
      const canvas = await html2canvas(pages[i], {
        scale: 3,
        useCORS: true,
        backgroundColor: '#f8fafc',
        logging: false
      });
      const imgData = canvas.toDataURL('image/png');
      const imgHeight = canvas.height * usableWidth / canvas.width;

      if (i > 0) pdf.addPage();
      let remainingHeight = imgHeight;
      let y = margin;
      pdf.addImage(imgData, 'PNG', margin, y, usableWidth, imgHeight);
      remainingHeight -= usableHeight;

      while (remainingHeight > 0) {
        pdf.addPage();
        y = margin - (imgHeight - remainingHeight);
        pdf.addImage(imgData, 'PNG', margin, y, usableWidth, imgHeight);
        remainingHeight -= usableHeight;
      }
    }

    pdf.save(baseName + '_原文+中文结果.pdf');
    setStatus('PDF 导出完成。当前版本已提高原文清晰度、加宽双栏，并在导出前二次防重叠。', 'ok');
    progressText.textContent = 'PDF 已导出';
  } catch (error) {
    setStatus('导出 PDF 失败：' + (error.message || error), 'error');
  } finally {
    wrapper.remove();
    exportPdfBtn.disabled = false;
  }
}

async function handleStart() {
  const file = pdfInput.files[0];
  if (!file) {
    setStatus("请先选择一个 PDF 文件。", "error");
    return;
  }
  if (!getConfig().apiKey) {
    setStatus("请先填写火山方舟 API Key。", "error");
    return;
  }
  if (!getConfig().model) {
    setStatus("请先填写模型 / 推理接入点 ID。", "error");
    return;
  }

  const requestCount = clampNumber(attemptCountInput.value || 2, 1, 6, 2);
  const pageConcurrency = clampNumber(pageConcurrencyInput.value || 2, 1, 6, 2);
  attemptCountInput.value = String(requestCount);
  pageConcurrencyInput.value = String(pageConcurrency);

  startBtn.disabled = true;
  exportHtmlBtn.disabled = true;
  exportPdfBtn.disabled = true;
  pdfViewer.innerHTML = "";
  resultViewer.innerHTML = "";
  state.pages = [];
  resetStats();

  try {
    setStatus("正在读取 PDF...");
    progressText.textContent = "读取中";

    const fileUrl = URL.createObjectURL(file);
    const pdf = await pdfjsLib.getDocument(fileUrl).promise;

    const rawLimit = String(pageLimitInput.value || "").trim();
    const requestedLimit = rawLimit ? Number(rawLimit) : pdf.numPages;
    const finalLimit = Number.isFinite(requestedLimit) && requestedLimit > 0
      ? Math.min(pdf.numPages, Math.floor(requestedLimit))
      : pdf.numPages;

    pageCountEl.textContent = finalLimit + " / " + pdf.numPages + " 页";

    state.stats.totalPages = finalLimit;
    state.stats.totalAttempts = finalLimit * requestCount;
    updateMetrics();

    for (let i = 1; i <= finalLimit; i++) {
      progressText.textContent = "渲染第 " + i + " 页";
      const pageObj = await renderPdfPage(pdf, i);
      state.pages.push(pageObj);
      createPageResultPlaceholder(pageObj);
    }

    setStatus(
      "开始并发处理：总页数 " + finalLimit +
      "；每页请求数 " + requestCount +
      "；页面并发数 " + pageConcurrency +
      "。单页失败不会中断其他页。",
      "warn"
    );

    await runPagesWithConcurrency(state.pages, pageConcurrency, requestCount);

    if (state.stats.successPages > 0) {
      setStatus("页面翻译已完成，正在生成全文总结与韩国电商运营注意事项……", "warn");
      try {
        await generateDocumentAnalysis();
      } catch (error) {
        setStatus("页面翻译完成，但全文总结生成失败：" + error.message, "warn");
      }
    }

    if (state.stats.failedPages > 0) {
      setStatus(
        "处理完成：成功 " + state.stats.successPages + " 页，失败 " + state.stats.failedPages + " 页。失败页已单独标记，不影响其他页结果。",
        "warn"
      );
    } else {
      setStatus("处理完成：全部页面已成功生成中文页面，并附带多维度分析与置信度。", "ok");
    }

    progressText.textContent = "完成";
    exportHtmlBtn.disabled = false;
    exportPdfBtn.disabled = false;
  } catch (error) {
    setStatus("处理失败：" + error.message, "error");
    progressText.textContent = "失败";
  } finally {
    startBtn.disabled = false;
  }
}

window.addEventListener("error", function(event) {
  setStatus("页面脚本报错：" + event.message, "error");
});

window.addEventListener("unhandledrejection", function(event) {
  const reason = event.reason && event.reason.message ? event.reason.message : String(event.reason || "未知错误");
  setStatus("运行时错误：" + reason, "error");
});

testBtn.addEventListener("click", testConnection);
startBtn.addEventListener("click", handleStart);
exportHtmlBtn.addEventListener("click", exportTranslationHtml);
exportPdfBtn.addEventListener("click", exportTranslationPdf);
clearCacheBtn.addEventListener("click", function() {
  const removed = clearAllTranslatorCache();
  state.stats.cacheHits = 0;
  updateMetrics();
  setStatus("已清空本工具缓存，共移除 " + removed + " 条缓存记录。", "warn");
});
