// GridReady Editorial Desk — Browser-Only CMS backed directly by GitHub REST & GraphQL APIs
// Token stays strictly in the editor's local browser (localStorage) and is only sent to api.github.com.

const STORAGE_KEY = "gridready_admin_session_v1";

const state = {
  repo: "mannuragie/gnews",
  token: "",
  user: null,
  activeTab: "drafts",
  prs: [],
  selectedPr: null,
  selectedPrFile: null, // { path, sha, branch, frontmatter, body }
  siteConfig: null,
  siteConfigSha: "",
  affiliates: [],
  affiliatesSha: "",
  publishedFiles: [],
  selectedPublished: null, // { path, sha, frontmatter, body, isNew }
  previewMode: false,
};

document.addEventListener("DOMContentLoaded", () => {
  initAuthForm();
  initTabs();
  restoreSession();
});

/* ---------------- Session & GitHub API Helpers ---------------- */
function restoreSession() {
  const saved = localStorage.getItem(STORAGE_KEY);
  const repoInput = document.getElementById("login-repo");
  if (repoInput && window.__GRIDREADY_DEFAULT_REPO__) {
    repoInput.value = window.__GRIDREADY_DEFAULT_REPO__;
    state.repo = window.__GRIDREADY_DEFAULT_REPO__;
  }
  if (!saved) return;
  try {
    const parsed = JSON.parse(saved);
    if (parsed.repo && parsed.token) {
      state.repo = parsed.repo;
      state.token = parsed.token;
      connectAndLoad();
    }
  } catch {
    localStorage.removeItem(STORAGE_KEY);
  }
}

function initAuthForm() {
  const form = document.getElementById("admin-login-form");
  const logoutBtn = document.getElementById("btn-logout");
  const refreshBtn = document.getElementById("btn-refresh-all");
  const runBotBtn = document.getElementById("btn-run-bot");

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const repo = document.getElementById("login-repo").value.trim().replace(/^https?:\/\/github\.com\//, "").replace(/\/+$/, "");
    const token = document.getElementById("login-token").value.trim();
    if (!repo || !token) return;
    state.repo = repo;
    state.token = token;
    await connectAndLoad(true);
  });

  logoutBtn?.addEventListener("click", () => {
    localStorage.removeItem(STORAGE_KEY);
    state.token = "";
    state.user = null;
    document.getElementById("admin-workspace").classList.add("hidden");
    document.getElementById("admin-auth-view").classList.remove("hidden");
    document.getElementById("admin-user-pill").classList.add("hidden");
    document.getElementById("btn-logout").classList.add("hidden");
    document.getElementById("login-token").value = "";
  });

  refreshBtn?.addEventListener("click", () => loadAllData());
  runBotBtn?.addEventListener("click", () => triggerDraftWorkflow());
}

async function ghFetch(endpoint, options = {}) {
  const url = endpoint.startsWith("http") ? endpoint : `https://api.github.com${endpoint}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${state.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });

  if (res.status === 204) return null;
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { message: text };
  }
  if (!res.ok) {
    throw new Error(json?.message || `GitHub API error (${res.status})`);
  }
  return json;
}

function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  bytes.forEach((b) => (binary += String.fromCharCode(b)));
  return btoa(binary);
}

function decodeBase64Utf8(b64) {
  const clean = (b64 || "").replace(/\s+/g, "");
  const binary = atob(clean);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function showBanner(message, type = "info") {
  const el = document.getElementById("admin-status-banner");
  if (!el) return;
  el.className = `status-banner is-visible status-banner--${type}`;
  el.innerHTML = message;
}

function clearBanner() {
  const el = document.getElementById("admin-status-banner");
  if (el) el.className = "status-banner";
}

function showLoginError(msg) {
  const el = document.getElementById("login-error");
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("hidden");
}

async function connectAndLoad(save = false) {
  const errEl = document.getElementById("login-error");
  errEl?.classList.add("hidden");
  const submitBtn = document.getElementById("login-submit-btn");
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Connecting...";
  }

  try {
    const [user, repoInfo] = await Promise.all([
      ghFetch("/user"),
      ghFetch(`/repos/${state.repo}`),
    ]);
    if (!repoInfo.permissions?.push) {
      throw new Error(`Token hanya punya akses baca ke ${state.repo}. Pastikan izin Contents & Pull requests = Read and write.`);
    }
    state.user = user;
    if (save) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ repo: state.repo, token: state.token }));
    }

    document.getElementById("admin-auth-view").classList.add("hidden");
    document.getElementById("admin-workspace").classList.remove("hidden");
    const pill = document.getElementById("admin-user-pill");
    pill.textContent = `${user.login} · ${state.repo}`;
    pill.classList.remove("hidden");
    document.getElementById("btn-logout").classList.remove("hidden");

    await loadAllData();
  } catch (err) {
    localStorage.removeItem(STORAGE_KEY);
    showLoginError(`Gagal terhubung: ${err.message}`);
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = "Connect Editorial Desk";
    }
  }
}

async function loadAllData() {
  showBanner("Menyinkronkan Draft PR, artikel, author, dan affiliate dari GitHub...", "info");
  try {
    const [prs, siteRes, affRes, articlesDir, guidesDir] = await Promise.all([
      ghFetch(`/repos/${state.repo}/pulls?state=open&per_page=30`),
      ghFetch(`/repos/${state.repo}/contents/config/site.json`),
      ghFetch(`/repos/${state.repo}/contents/data/affiliates.json`),
      ghFetch(`/repos/${state.repo}/contents/content/articles`).catch(() => []),
      ghFetch(`/repos/${state.repo}/contents/content/guides`).catch(() => []),
    ]);

    state.prs = prs || [];
    state.siteConfigSha = siteRes.sha;
    state.siteConfig = JSON.parse(decodeBase64Utf8(siteRes.content));
    state.affiliatesSha = affRes.sha;
    state.affiliates = JSON.parse(decodeBase64Utf8(affRes.content));
    state.publishedFiles = [
      ...(Array.isArray(articlesDir) ? articlesDir : []).filter((f) => f.name.endsWith(".md")).map((f) => ({ ...f, section: "News" })),
      ...(Array.isArray(guidesDir) ? guidesDir : []).filter((f) => f.name.endsWith(".md")).map((f) => ({ ...f, section: "Guide" })),
    ];

    document.getElementById("count-drafts").textContent = String(state.prs.length);
    document.getElementById("count-published").textContent = String(state.publishedFiles.length);

    renderDraftQueue();
    renderPublishedList();
    renderSettingsForm();
    renderAffiliatesForm();
    clearBanner();
  } catch (err) {
    showBanner(`Gagal memuat data: ${escapeHtml(err.message)}`, "error");
  }
}

/* ---------------- Tabs ---------------- */
function initTabs() {
  document.querySelectorAll(".admin-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      state.activeTab = target;
      document.querySelectorAll(".admin-tab").forEach((b) => b.classList.toggle("is-active", b === btn));
      document.querySelectorAll(".admin-tab-panel").forEach((p) => {
        p.classList.toggle("hidden", p.id !== `panel-${target}`);
      });
    });
  });
}

/* ---------------- Tab 1: Draft PR Review Queue ---------------- */
function renderDraftQueue() {
  const list = document.getElementById("draft-queue-list");
  const editorWrap = document.getElementById("draft-editor-wrap");
  if (!state.prs.length) {
    list.innerHTML = `<li style="padding:1rem;font-size:0.88rem;color:var(--ink-muted);">Belum ada Draft PR yang menunggu review. Klik <strong>Generate Draft Baru</strong> di kanan atas untuk membuat draft 5W1H sekarang.</li>`;
    editorWrap.innerHTML = `<div class="admin-card"><h2>Semua Draft Sudah Direview</h2><p style="color:var(--ink-secondary);margin:0;">Tidak ada draft tertunda saat ini. Anda bisa klik tombol <strong>Generate Draft Baru</strong> untuk menarik berita terbaru dari Google Trends &amp; RSS resmi, atau menulis artikel manual di tab <strong>Artikel &amp; Guides</strong>.</p></div>`;
    return;
  }

  list.innerHTML = state.prs
    .map(
      (pr) => `
    <li class="queue-item">
      <button type="button" data-pr="${pr.number}" class="${state.selectedPr?.number === pr.number ? "is-selected" : ""}">
        <div class="queue-item__title">${escapeHtml(pr.title)}</div>
        <div class="queue-item__meta">PR #${pr.number} · ${pr.draft ? "Draft" : "Ready"} · ${formatShortDate(pr.created_at)}</div>
      </button>
    </li>
  `
    )
    .join("");

  list.querySelectorAll("button[data-pr]").forEach((btn) => {
    btn.addEventListener("click", () => openPrDraft(Number(btn.dataset.pr)));
  });

  if (!state.selectedPr || !state.prs.some((p) => p.number === state.selectedPr.number)) {
    openPrDraft(state.prs[0].number);
  }
}

async function openPrDraft(prNumber) {
  const pr = state.prs.find((p) => p.number === prNumber);
  if (!pr) return;
  state.selectedPr = pr;
  state.previewMode = false;
  document.querySelectorAll("#draft-queue-list button[data-pr]").forEach((b) => {
    b.classList.toggle("is-selected", Number(b.dataset.pr) === prNumber);
  });

  const editorWrap = document.getElementById("draft-editor-wrap");
  editorWrap.innerHTML = `<div class="admin-card"><p style="margin:0;color:var(--ink-muted);">Memuat artikel dari PR #${prNumber}...</p></div>`;

  try {
    const files = await ghFetch(`/repos/${state.repo}/pulls/${prNumber}/files`);
    const mdFile = files.find((f) => f.filename.startsWith("content/") && f.filename.endsWith(".md"));
    if (!mdFile) {
      editorWrap.innerHTML = `<div class="admin-card"><p>PR #${prNumber} tidak berisi file Markdown artikel.</p></div>`;
      return;
    }

    const branch = pr.head.ref;
    const fileRes = await ghFetch(`/repos/${state.repo}/contents/${mdFile.filename}?ref=${encodeURIComponent(branch)}`);
    const rawMd = decodeBase64Utf8(fileRes.content);
    const { data, body } = parseFrontmatter(rawMd);

    state.selectedPrFile = {
      path: mdFile.filename,
      sha: fileRes.sha,
      branch,
      frontmatter: data,
      body,
    };

    renderArticleEditor(editorWrap, {
      mode: "pr",
      pr,
      file: state.selectedPrFile,
    });
  } catch (err) {
    editorWrap.innerHTML = `<div class="admin-card"><p style="color:#8a2318;">Gagal memuat file PR: ${escapeHtml(err.message)}</p></div>`;
  }
}

function renderArticleEditor(container, { mode, pr = null, file }) {
  const fm = file.frontmatter || {};
  const defaultAuthor = state.siteConfig?.defaultAuthor?.name || "Editorial Team";
  const authorValue = fm.author || defaultAuthor;
  const selectedAffiliates = new Set(Array.isArray(fm.affiliateProducts) ? fm.affiliateProducts : []);
  const sources = Array.isArray(fm.sources) ? fm.sources : [];
  const keywordsStr = Array.isArray(fm.keywords) ? fm.keywords.join(", ") : "";

  // Extract checklist items from PR body if in PR mode
  let factCheckHtml = "";
  if (mode === "pr" && pr) {
    const checklistLines = (pr.body || "")
      .split(/\r?\n/)
      .filter((l) => l.trim().startsWith("- [ ]"))
      .map((l) => l.replace(/^- \[ \]\s*/, "").trim());
    const sourceLinks = sources.length
      ? sources
          .map((s) => `<a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.title || s.url)} &nearr;</a>`)
          .join("<br>")
      : "Cek link sumber di dalam artikel";

    factCheckHtml = `
      <div class="factcheck-box">
        <h3>Verifikasi Sumber &amp; Checklist Etika (PR #${pr.number})</h3>
        <div style="font-size:0.86rem;margin-bottom:0.5rem;"><strong>Sumber Resmi:</strong><br>${sourceLinks}</div>
        ${
          checklistLines.length
            ? `<ul class="factcheck-list">${checklistLines
                .map((item) => `<li><label><input type="checkbox"> <span>${escapeHtml(item)}</span></label></li>`)
                .join("")}</ul>`
            : ""
        }
      </div>
    `;
  }

  const heroOptions = [
    { val: "/assets/images/solar-home-battery.jpg", label: "Solar Home & Garage Battery (Photo)" },
    { val: "/assets/images/grid-demand-chart.svg", label: "U.S. Grid Load & Storage Chart (SVG)" },
    { val: "/assets/images/backup-sizing-diagram.svg", label: "24-Hour Backup Tiers Diagram (SVG)" },
  ];
  const currentHero = fm.heroImage || "/assets/images/solar-home-battery.jpg";

  container.innerHTML = `
    <div class="admin-card">
      <div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:0.5rem;margin-bottom:1rem;">
        <h2 style="margin:0;">${mode === "pr" ? `Review Draft PR #${pr.number}` : file.isNew ? "Tulis Artikel / Guide Baru" : `Edit: ${escapeHtml(file.path)}`}</h2>
        <span style="font-family:var(--font-mono);font-size:0.75rem;color:var(--ink-muted);">${escapeHtml(file.path || "auto-slug")}</span>
      </div>

      ${factCheckHtml}

      <form id="article-editor-form" onsubmit="return false;">
        <div class="field">
          <label for="ed-title">Judul Artikel (Headline)</label>
          <input id="ed-title" type="text" value="${escapeHtml(fm.title || "")}" required>
        </div>

        <div class="field">
          <label for="ed-summary">Ringkasan / Deck (1–2 Kalimat untuk Google News &amp; SEO)</label>
          <textarea id="ed-summary" rows="2">${escapeHtml(fm.summary || "")}</textarea>
        </div>

        <div class="field-row-3">
          <div class="field">
            <label for="ed-category">Kategori</label>
            <select id="ed-category">
              <option value="grid-outages" ${fm.category === "grid-outages" ? "selected" : ""}>Grid &amp; Outages</option>
              <option value="solar-policy" ${fm.category === "solar-policy" ? "selected" : ""}>Solar &amp; Policy</option>
              <option value="gear-releases" ${fm.category === "gear-releases" ? "selected" : ""}>Gear &amp; Releases</option>
              <option value="guides" ${fm.category === "guides" || fm.type === "guide" ? "selected" : ""}>Buying Guide (Evergreen)</option>
            </select>
          </div>
          <div class="field">
            <label for="ed-author">Penulis (Author)</label>
            <input id="ed-author" type="text" value="${escapeHtml(authorValue)}">
          </div>
          <div class="field">
            <label for="ed-hero">Gambar Utama (Hero)</label>
            <select id="ed-hero">
              ${heroOptions.map((o) => `<option value="${o.val}" ${currentHero === o.val ? "selected" : ""}>${o.label}</option>`).join("")}
              ${!heroOptions.some((o) => o.val === currentHero) ? `<option value="${escapeHtml(currentHero)}" selected>Custom: ${escapeHtml(currentHero)}</option>` : ""}
            </select>
          </div>
        </div>

        <div class="field-row-2">
          <div class="field">
            <label for="ed-caption">Caption Gambar</label>
            <input id="ed-caption" type="text" value="${escapeHtml(fm.heroCaption || "")}">
          </div>
          <div class="field">
            <label for="ed-keywords">Keywords (pisahkan dengan koma)</label>
            <input id="ed-keywords" type="text" value="${escapeHtml(keywordsStr)}">
          </div>
        </div>

        <div class="field">
          <label for="ed-source-url">Link Sumber Resmi Utama (Wajib untuk 5W1H)</label>
          <div class="field-row-2">
            <input id="ed-source-title" type="text" placeholder="Nama Lembaga — Judul Sumber" value="${escapeHtml(sources[0]?.title || "")}">
            <input id="ed-source-url" type="url" placeholder="https://www.eia.gov/..." value="${escapeHtml(sources[0]?.url || "")}">
          </div>
        </div>

        <div class="field">
          <label>Produk Affiliate Terkait (Opsional — Tampil di Blok Related Gear)</label>
          <div class="checkbox-chip-grid">
            ${state.affiliates
              .map(
                (a) => `
              <label class="checkbox-chip">
                <input type="checkbox" name="ed-affiliate" value="${escapeHtml(a.id)}" ${selectedAffiliates.has(a.id) ? "checked" : ""}>
                <span><strong>${escapeHtml(a.brand)}</strong> · ${escapeHtml(a.name)}</span>
              </label>
            `
              )
              .join("")}
          </div>
        </div>

        <div class="field">
          <div class="editor-toolbar">
            <label for="ed-body" style="margin:0;">Isi Artikel (Markdown 5W1H)</label>
            <button id="btn-toggle-preview" type="button" class="btn btn--outline" style="padding:0.32rem 0.7rem;font-size:0.75rem;">Preview Tampilan</button>
          </div>
          <textarea id="ed-body" class="mono-editor">${escapeHtml(file.body || "")}</textarea>
          <div id="ed-preview" class="preview-pane prose hidden"></div>
        </div>

        <div class="action-bar">
          <div class="action-bar__group">
            ${
              mode === "pr"
                ? `
              <button id="btn-approve-publish" type="button" class="btn btn--publish">Approve &amp; Publish Live</button>
              <button id="btn-save-draft" type="button" class="btn btn--outline">Simpan Perubahan Draft</button>
            `
                : `
              <button id="btn-save-published" type="button" class="btn btn--publish">${file.isNew ? "Publish Artikel Baru" : "Simpan &amp; Update Live"}</button>
            `
            }
          </div>
          ${
            mode === "pr"
              ? `<button id="btn-reject-pr" type="button" class="btn btn--danger">Tolak &amp; Tutup Draft</button>`
              : ""
          }
        </div>
      </form>
    </div>
  `;

  // Preview Toggle
  const previewBtn = container.querySelector("#btn-toggle-preview");
  const bodyArea = container.querySelector("#ed-body");
  const previewPane = container.querySelector("#ed-preview");
  previewBtn?.addEventListener("click", () => {
    state.previewMode = !state.previewMode;
    if (state.previewMode) {
      previewPane.innerHTML = simpleMarkdownPreview(bodyArea.value);
      bodyArea.classList.add("hidden");
      previewPane.classList.remove("hidden");
      previewBtn.textContent = "Kembali ke Editor";
    } else {
      bodyArea.classList.remove("hidden");
      previewPane.classList.add("hidden");
      previewBtn.textContent = "Preview Tampilan";
    }
  });

  if (mode === "pr") {
    container.querySelector("#btn-save-draft")?.addEventListener("click", () => savePrDraft(false));
    container.querySelector("#btn-approve-publish")?.addEventListener("click", () => savePrDraft(true));
    container.querySelector("#btn-reject-pr")?.addEventListener("click", () => rejectPrDraft());
  } else {
    container.querySelector("#btn-save-published")?.addEventListener("click", () => savePublishedEntry(file));
  }
}

function collectEditorMarkdown(existingFm, publishNow) {
  const title = document.getElementById("ed-title").value.trim();
  const summary = document.getElementById("ed-summary").value.trim();
  const category = document.getElementById("ed-category").value;
  const author = document.getElementById("ed-author").value.trim() || state.siteConfig?.defaultAuthor?.name || "Editorial Team";
  const heroImage = document.getElementById("ed-hero").value;
  const heroCaption = document.getElementById("ed-caption").value.trim();
  const keywords = document
    .getElementById("ed-keywords")
    .value.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const sourceTitle = document.getElementById("ed-source-title").value.trim();
  const sourceUrl = document.getElementById("ed-source-url").value.trim();
  const affiliateProducts = [...document.querySelectorAll('input[name="ed-affiliate"]:checked')].map((el) => el.value);
  const body = document.getElementById("ed-body").value.trim();

  if (!title || !body) {
    throw new Error("Judul dan isi artikel tidak boleh kosong.");
  }

  const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const isGuide = category === "guides";
  const slug = existingFm.slug || `${slugify(title)}-${nowIso.slice(0, 10)}`;

  const sources = [];
  if (sourceUrl) {
    sources.push({ title: sourceTitle || sourceUrl, url: sourceUrl });
  }
  if (Array.isArray(existingFm.sources)) {
    for (const s of existingFm.sources.slice(1)) {
      if (s?.url && s.url !== sourceUrl) sources.push(s);
    }
  }

  const fm = {
    title,
    slug,
    type: isGuide ? "guide" : "article",
    category,
    status: publishNow ? "published" : existingFm.status || "draft",
    verifiedByHuman: publishNow ? true : Boolean(existingFm.verifiedByHuman),
    aiAssisted: existingFm.aiAssisted !== undefined ? existingFm.aiAssisted : false,
    publishedAt: existingFm.publishedAt || nowIso,
    updatedAt: nowIso,
    author,
    summary,
    heroImage,
    heroAlt: existingFm.heroAlt || title,
    heroCaption,
    keywords,
    sources,
    affiliateProducts,
  };

  return { fm, markdown: serializeMarkdown(fm, body) };
}

async function savePrDraft(publishAndMerge) {
  const pr = state.selectedPr;
  const file = state.selectedPrFile;
  if (!pr || !file) return;

  try {
    const { fm, markdown } = collectEditorMarkdown(file.frontmatter, publishAndMerge);
    showBanner(
      publishAndMerge
        ? `Menyimpan verifikasi & mempublikasikan PR #${pr.number} ke website live...`
        : `Menyimpan perubahan draft ke PR #${pr.number}...`,
      "info"
    );

    // 1. Update markdown file on the PR branch
    const putRes = await ghFetch(`/repos/${state.repo}/contents/${file.path}`, {
      method: "PUT",
      body: JSON.stringify({
        message: publishAndMerge
          ? `editorial: verify and publish "${fm.title}"`
          : `editorial: update draft "${fm.title}"`,
        content: encodeBase64Utf8(markdown),
        sha: file.sha,
        branch: file.branch,
      }),
    });
    file.sha = putRes.content.sha;
    file.frontmatter = fm;

    if (!publishAndMerge) {
      showBanner(`Draft PR #${pr.number} berhasil disimpan!`, "success");
      return;
    }

    // 2. If PR is marked as draft, mark it ready via GraphQL
    if (pr.draft && pr.node_id) {
      await ghFetch("https://api.github.com/graphql", {
        method: "POST",
        body: JSON.stringify({
          query: `mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }`,
          variables: { id: pr.node_id },
        }),
      });
    }

    // 3. Merge PR into main -> triggers GitHub Pages auto-deploy
    await ghFetch(`/repos/${state.repo}/pulls/${pr.number}/merge`, {
      method: "PUT",
      body: JSON.stringify({
        merge_method: "squash",
        commit_title: `publish: ${fm.title}`,
      }),
    });

    // 4. Clean up merged draft branch (non-fatal)
    await ghFetch(`/repos/${state.repo}/git/refs/heads/${encodeURIComponent(file.branch)}`, {
      method: "DELETE",
    }).catch(() => {});

    state.selectedPr = null;
    state.selectedPrFile = null;
    await loadAllData();
    showBanner(
      `<strong>Berhasil dipublish!</strong> Artikel "<em>${escapeHtml(fm.title)}</em>" sedang dibangun oleh GitHub Pages dan akan live dalam ~30 detik.`,
      "success"
    );
  } catch (err) {
    showBanner(`Gagal menyimpan/publish: ${escapeHtml(err.message)}`, "error");
  }
}

async function rejectPrDraft() {
  const pr = state.selectedPr;
  const file = state.selectedPrFile;
  if (!pr || !confirm(`Yakin ingin menutup dan menolak Draft PR #${pr.number}?`)) return;

  try {
    showBanner(`Menutup Draft PR #${pr.number}...`, "info");
    await ghFetch(`/repos/${state.repo}/pulls/${pr.number}`, {
      method: "PATCH",
      body: JSON.stringify({ state: "closed" }),
    });
    if (file?.branch) {
      await ghFetch(`/repos/${state.repo}/git/refs/heads/${encodeURIComponent(file.branch)}`, {
        method: "DELETE",
      }).catch(() => {});
    }
    state.selectedPr = null;
    state.selectedPrFile = null;
    await loadAllData();
    showBanner(`Draft PR #${pr.number} telah ditolak & ditutup.`, "success");
  } catch (err) {
    showBanner(`Gagal menutup PR: ${escapeHtml(err.message)}`, "error");
  }
}

async function triggerDraftWorkflow() {
  const btn = document.getElementById("btn-run-bot");
  if (btn) btn.disabled = true;
  try {
    showBanner("Menjalankan bot Google Trends + RSS 5W1H di GitHub Actions...", "info");
    await ghFetch(`/repos/${state.repo}/actions/workflows/daily-drafts.yml/dispatches`, {
      method: "POST",
      body: JSON.stringify({ ref: "main" }),
    });
    showBanner(
      "Bot 5W1H sudah dijalankan! Tunggu ~25 detik lalu klik tombol <strong>Refresh</strong> untuk melihat Draft PR baru di daftar antrean.",
      "success"
    );
  } catch (err) {
    showBanner(
      `Gagal menjalankan bot: ${escapeHtml(err.message)}. Pastikan token Anda memiliki izin <strong>Actions: Read and write</strong>.`,
      "error"
    );
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* ---------------- Tab 2: Published Articles & New Composer ---------------- */
function renderPublishedList() {
  const list = document.getElementById("published-list");
  const newBtn = document.getElementById("btn-new-article");

  newBtn.onclick = () => {
    state.selectedPublished = {
      path: "",
      sha: "",
      frontmatter: {
        category: "grid-outages",
        author: state.siteConfig?.defaultAuthor?.name || "",
        heroImage: "/assets/images/solar-home-battery.jpg",
        status: "published",
        verifiedByHuman: true,
        aiAssisted: false,
      },
      body: "## What Happened\n\nWrite your verified 5W1H reporting here...\n\n## Why It Matters for Homeowners\n\nAdd practical context...\n",
      isNew: true,
    };
    renderArticleEditor(document.getElementById("published-editor-wrap"), {
      mode: "published",
      file: state.selectedPublished,
    });
  };

  list.innerHTML = state.publishedFiles
    .map(
      (f) => `
    <li class="queue-item">
      <button type="button" data-path="${escapeHtml(f.path)}" class="${state.selectedPublished?.path === f.path ? "is-selected" : ""}">
        <div class="queue-item__title">${escapeHtml(f.name.replace(/\.md$/, "").replaceAll("-", " "))}</div>
        <div class="queue-item__meta">${escapeHtml(f.section)} · ${escapeHtml(f.path)}</div>
      </button>
    </li>
  `
    )
    .join("");

  list.querySelectorAll("button[data-path]").forEach((btn) => {
    btn.addEventListener("click", () => openPublishedFile(btn.dataset.path));
  });
}

async function openPublishedFile(filePath) {
  const wrap = document.getElementById("published-editor-wrap");
  wrap.innerHTML = `<div class="admin-card"><p style="margin:0;color:var(--ink-muted);">Memuat ${escapeHtml(filePath)}...</p></div>`;
  try {
    const res = await ghFetch(`/repos/${state.repo}/contents/${filePath}`);
    const raw = decodeBase64Utf8(res.content);
    const { data, body } = parseFrontmatter(raw);
    state.selectedPublished = { path: filePath, sha: res.sha, frontmatter: data, body, isNew: false };
    renderPublishedList();
    renderArticleEditor(wrap, { mode: "published", file: state.selectedPublished });
  } catch (err) {
    wrap.innerHTML = `<div class="admin-card"><p style="color:#8a2318;">Gagal memuat file: ${escapeHtml(err.message)}</p></div>`;
  }
}

async function savePublishedEntry(file) {
  try {
    const { fm, markdown } = collectEditorMarkdown(file.frontmatter, true);
    const targetPath = file.isNew
      ? `${fm.type === "guide" ? "content/guides" : "content/articles"}/${fm.slug}.md`
      : file.path;

    showBanner(`Menyimpan & mempublikasikan ${targetPath}...`, "info");
    const body = {
      message: file.isNew ? `publish: ${fm.title}` : `editorial: update "${fm.title}"`,
      content: encodeBase64Utf8(markdown),
      branch: "main",
    };
    if (file.sha) body.sha = file.sha;

    await ghFetch(`/repos/${state.repo}/contents/${targetPath}`, {
      method: "PUT",
      body: JSON.stringify(body),
    });

    await loadAllData();
    await openPublishedFile(targetPath);
    showBanner(`<strong>Tersimpan!</strong> Perubahan akan live di website dalam ~30 detik.`, "success");
  } catch (err) {
    showBanner(`Gagal menyimpan artikel: ${escapeHtml(err.message)}`, "error");
  }
}

/* ---------------- Tab 3: Author, Site & AdSense Settings ---------------- */
function renderSettingsForm() {
  const cfg = state.siteConfig;
  if (!cfg) return;
  const wrap = document.getElementById("panel-settings");
  const author = cfg.defaultAuthor || {};
  const mon = cfg.monetization || {};
  const slots = mon.adsenseSlots || {};

  wrap.innerHTML = `
    <div class="admin-card">
      <h2>Pengaturan Author, Publikasi &amp; Google AdSense</h2>
      <p style="color:var(--ink-secondary);margin:0 0 1.4rem;">Perubahan langsung tersimpan ke <code>config/site.json</code> dan otomatis memperbarui seluruh halaman situs.</p>

      <form id="site-settings-form" onsubmit="return false;">
        <h3 style="font-family:var(--font-mono);font-size:0.8rem;text-transform:uppercase;color:var(--accent-teal);margin:0 0 0.85rem;">1. Profil Penulis (Author — Wajib Transparan untuk Google News)</h3>
        <div class="field-row-2">
          <div class="field">
            <label for="set-author-name">Nama Asli Penulis</label>
            <input id="set-author-name" type="text" value="${escapeHtml(author.name || "")}" required>
          </div>
          <div class="field">
            <label for="set-author-slug">Slug URL Author</label>
            <input id="set-author-slug" type="text" value="${escapeHtml(author.slug || "")}" required>
          </div>
        </div>
        <div class="field-row-2">
          <div class="field">
            <label for="set-author-role">Jabatan / Role</label>
            <input id="set-author-role" type="text" value="${escapeHtml(author.role || "")}">
          </div>
          <div class="field">
            <label for="set-author-email">Email Author</label>
            <input id="set-author-email" type="email" value="${escapeHtml(author.email || "")}">
          </div>
        </div>
        <div class="field">
          <label for="set-author-bio">Biografi Singkat Penulis</label>
          <textarea id="set-author-bio" rows="3">${escapeHtml(author.bio || "")}</textarea>
        </div>

        <hr style="border:none;border-top:1px solid var(--border-hairline);margin:1.5rem 0;">

        <h3 style="font-family:var(--font-mono);font-size:0.8rem;text-transform:uppercase;color:var(--accent-teal);margin:0 0 0.85rem;">2. Identitas Publikasi</h3>
        <div class="field-row-2">
          <div class="field">
            <label for="set-site-name">Nama Media / Website</label>
            <input id="set-site-name" type="text" value="${escapeHtml(cfg.name || "")}" required>
          </div>
          <div class="field">
            <label for="set-publisher-name">Nama Penerbit (Publisher)</label>
            <input id="set-publisher-name" type="text" value="${escapeHtml(cfg.publisher?.name || "")}">
          </div>
        </div>
        <div class="field-row-2">
          <div class="field">
            <label for="set-contact-email">Email Newsroom / Koreksi</label>
            <input id="set-contact-email" type="email" value="${escapeHtml(cfg.contactEmail || "")}">
          </div>
          <div class="field">
            <label for="set-location">Lokasi Redaksi</label>
            <input id="set-location" type="text" value="${escapeHtml(cfg.location || "")}">
          </div>
        </div>
        <div class="field">
          <label for="set-tagline">Tagline</label>
          <input id="set-tagline" type="text" value="${escapeHtml(cfg.tagline || "")}">
        </div>

        <hr style="border:none;border-top:1px solid var(--border-hairline);margin:1.5rem 0;">

        <h3 style="font-family:var(--font-mono);font-size:0.8rem;text-transform:uppercase;color:var(--accent-amber);margin:0 0 0.85rem;">3. Monetisasi — Google AdSense &amp; Disclosure</h3>
        <div class="field-row-2">
          <div class="field">
            <label for="set-adsense-pub">AdSense Publisher ID</label>
            <input id="set-adsense-pub" type="text" placeholder="ca-pub-xxxxxxxxxxxxxxxx" value="${escapeHtml(mon.adsensePublisherId || "")}">
            <div class="field-hint">Biarkan kosong sebelum akun AdSense Anda disetujui.</div>
          </div>
          <div class="field">
            <label for="set-slot-article">Slot ID: In-Article</label>
            <input id="set-slot-article" type="text" placeholder="1234567890" value="${escapeHtml(slots.inArticle || "")}">
          </div>
        </div>
        <div class="field-row-2">
          <div class="field">
            <label for="set-slot-sidebar">Slot ID: Sidebar</label>
            <input id="set-slot-sidebar" type="text" placeholder="1234567890" value="${escapeHtml(slots.sidebar || "")}">
          </div>
          <div class="field">
            <label for="set-slot-footer">Slot ID: Footer</label>
            <input id="set-slot-footer" type="text" placeholder="1234567890" value="${escapeHtml(slots.footer || "")}">
          </div>
        </div>
        <div class="field">
          <label for="set-aff-disclosure">Teks Disclosure Affiliate</label>
          <textarea id="set-aff-disclosure" rows="2">${escapeHtml(mon.affiliateDisclosureShort || "")}</textarea>
        </div>

        <div class="action-bar">
          <button id="btn-save-settings" type="submit" class="btn btn--publish">Simpan Pengaturan &amp; Deploy</button>
        </div>
      </form>
    </div>
  `;

  wrap.querySelector("#site-settings-form").addEventListener("submit", async () => {
    try {
      showBanner("Menyimpan config/site.json ke GitHub...", "info");
      const updated = structuredClone(state.siteConfig);
      updated.name = document.getElementById("set-site-name").value.trim();
      updated.tagline = document.getElementById("set-tagline").value.trim();
      updated.contactEmail = document.getElementById("set-contact-email").value.trim();
      updated.location = document.getElementById("set-location").value.trim();
      updated.publisher = { ...(updated.publisher || {}), name: document.getElementById("set-publisher-name").value.trim() };
      updated.defaultAuthor = {
        slug: slugify(document.getElementById("set-author-slug").value.trim() || document.getElementById("set-author-name").value.trim()),
        name: document.getElementById("set-author-name").value.trim(),
        role: document.getElementById("set-author-role").value.trim(),
        bio: document.getElementById("set-author-bio").value.trim(),
        email: document.getElementById("set-author-email").value.trim(),
      };
      updated.monetization = {
        adsensePublisherId: document.getElementById("set-adsense-pub").value.trim(),
        adsenseSlots: {
          inArticle: document.getElementById("set-slot-article").value.trim(),
          sidebar: document.getElementById("set-slot-sidebar").value.trim(),
          footer: document.getElementById("set-slot-footer").value.trim(),
        },
        affiliateDisclosureShort: document.getElementById("set-aff-disclosure").value.trim(),
      };

      const res = await ghFetch(`/repos/${state.repo}/contents/config/site.json`, {
        method: "PUT",
        body: JSON.stringify({
          message: `config: update author & site settings (${updated.defaultAuthor.name})`,
          content: encodeBase64Utf8(JSON.stringify(updated, null, 2) + "\n"),
          sha: state.siteConfigSha,
          branch: "main",
        }),
      });
      state.siteConfig = updated;
      state.siteConfigSha = res.content.sha;
      showBanner("<strong>Pengaturan Author &amp; Situs tersimpan!</strong> Website akan rebuild otomatis dalam ~30 detik.", "success");
    } catch (err) {
      showBanner(`Gagal menyimpan pengaturan: ${escapeHtml(err.message)}`, "error");
    }
  });
}

/* ---------------- Tab 4: Affiliate Catalog Manager ---------------- */
function renderAffiliatesForm() {
  const wrap = document.getElementById("panel-affiliates");
  wrap.innerHTML = `
    <div class="admin-card">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.75rem;margin-bottom:1.1rem;">
        <div>
          <h2 style="margin:0;">Katalog Produk Affiliate</h2>
          <p style="color:var(--ink-secondary);margin:0.25rem 0 0;">Ganti <strong>Affiliate URL</strong> dengan link resmi EcoFlow, Anker SOLIX, BLUETTI, Jackery, atau Amazon Associates Anda.</p>
        </div>
        <button id="btn-save-affiliates" type="button" class="btn btn--publish">Simpan Semua Link Affiliate</button>
      </div>
      <div id="affiliate-items-container">
        ${state.affiliates
          .map(
            (p, idx) => `
          <div class="affiliate-admin-item" data-idx="${idx}">
            <div class="field-row-3">
              <div class="field">
                <label>Brand</label>
                <input type="text" class="aff-brand" value="${escapeHtml(p.brand)}">
              </div>
              <div class="field">
                <label>Nama Produk</label>
                <input type="text" class="aff-name" value="${escapeHtml(p.name)}">
              </div>
              <div class="field">
                <label>Estimasi Harga</label>
                <input type="text" class="aff-price" value="${escapeHtml(p.priceEstimate)}">
              </div>
            </div>
            <div class="field-row-2">
              <div class="field">
                <label>Affiliate URL (Link Komisi Anda)</label>
                <input type="url" class="aff-url" value="${escapeHtml(p.affiliateUrl)}">
              </div>
              <div class="field">
                <label>Teks Tombol</label>
                <input type="text" class="aff-label" value="${escapeHtml(p.merchantLabel)}">
              </div>
            </div>
            <div class="field" style="margin-bottom:0;">
              <label>Cocok Untuk (Best For)</label>
              <input type="text" class="aff-best" value="${escapeHtml(p.bestFor)}">
            </div>
          </div>
        `
          )
          .join("")}
      </div>
    </div>
  `;

  wrap.querySelector("#btn-save-affiliates").addEventListener("click", async () => {
    try {
      showBanner("Menyimpan katalog affiliate ke data/affiliates.json...", "info");
      const updated = state.affiliates.map((orig, idx) => {
        const card = wrap.querySelector(`.affiliate-admin-item[data-idx="${idx}"]`);
        return {
          ...orig,
          brand: card.querySelector(".aff-brand").value.trim(),
          name: card.querySelector(".aff-name").value.trim(),
          priceEstimate: card.querySelector(".aff-price").value.trim(),
          affiliateUrl: card.querySelector(".aff-url").value.trim(),
          merchantLabel: card.querySelector(".aff-label").value.trim(),
          bestFor: card.querySelector(".aff-best").value.trim(),
        };
      });

      const res = await ghFetch(`/repos/${state.repo}/contents/data/affiliates.json`, {
        method: "PUT",
        body: JSON.stringify({
          message: "monetization: update affiliate product links",
          content: encodeBase64Utf8(JSON.stringify(updated, null, 2) + "\n"),
          sha: state.affiliatesSha,
          branch: "main",
        }),
      });
      state.affiliates = updated;
      state.affiliatesSha = res.content.sha;
      showBanner("<strong>Link affiliate tersimpan!</strong> Website & Kalkulator otomatis diperbarui dalam ~30 detik.", "success");
    } catch (err) {
      showBanner(`Gagal menyimpan affiliate: ${escapeHtml(err.message)}`, "error");
    }
  });
}

/* ---------------- Frontmatter Parser / Serializer & Helpers ---------------- */
function parseFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return { data: {}, body: raw };
  const data = {};
  const lines = match[1].split(/\r?\n/);
  let currentKey = null;
  let currentObj = null;

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const nested = line.match(/^\s{4,}([A-Za-z0-9_]+):\s*(.*)$/);
    if (nested && currentKey && currentObj) {
      currentObj[nested[1]] = parseScalar(nested[2]);
      continue;
    }
    const listObj = line.match(/^\s+-\s+([A-Za-z0-9_]+):\s*(.*)$/);
    if (listObj && currentKey) {
      if (!Array.isArray(data[currentKey])) data[currentKey] = [];
      currentObj = { [listObj[1]]: parseScalar(listObj[2]) };
      data[currentKey].push(currentObj);
      continue;
    }
    const listScalar = line.match(/^\s+-\s+(.*)$/);
    if (listScalar && currentKey) {
      if (!Array.isArray(data[currentKey])) data[currentKey] = [];
      currentObj = null;
      data[currentKey].push(parseScalar(listScalar[1]));
      continue;
    }
    const top = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (top) {
      currentKey = top[1];
      currentObj = null;
      const val = top[2].trim();
      data[currentKey] = val === "" ? [] : parseScalar(val);
    }
  }
  return { data, body: match[2].trim() };
}

function parseScalar(raw) {
  const s = raw.trim();
  if (s === "true") return true;
  if (s === "false") return false;
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).replaceAll('\\"', '"');
  }
  return s;
}

function yamlStr(val) {
  return String(val || "").replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", " ").trim();
}

function serializeMarkdown(fm, body) {
  const kwLines = (fm.keywords || []).map((k) => `  - "${yamlStr(k)}"`).join("\n");
  const srcLines = (fm.sources || [])
    .map((s) => `  - title: "${yamlStr(s.title)}"\n    url: "${yamlStr(s.url)}"`)
    .join("\n");
  const affLines = (fm.affiliateProducts || []).map((p) => `  - "${yamlStr(p)}"`).join("\n");

  return `---
title: "${yamlStr(fm.title)}"
slug: "${yamlStr(fm.slug)}"
type: "${yamlStr(fm.type)}"
category: "${yamlStr(fm.category)}"
status: "${yamlStr(fm.status)}"
verifiedByHuman: ${fm.verifiedByHuman ? "true" : "false"}
aiAssisted: ${fm.aiAssisted ? "true" : "false"}
publishedAt: "${yamlStr(fm.publishedAt)}"
updatedAt: "${yamlStr(fm.updatedAt)}"
author: "${yamlStr(fm.author)}"
summary: "${yamlStr(fm.summary)}"
heroImage: "${yamlStr(fm.heroImage)}"
heroAlt: "${yamlStr(fm.heroAlt)}"
heroCaption: "${yamlStr(fm.heroCaption)}"
keywords:${kwLines ? "\n" + kwLines : ""}
sources:${srcLines ? "\n" + srcLines : ""}
affiliateProducts:${affLines ? "\n" + affLines : ""}
---

${body.trim()}
`;
}

function simpleMarkdownPreview(md) {
  return md
    .split(/\n{2,}/)
    .map((block) => {
      const t = block.trim();
      if (t.startsWith("### ")) return `<h3>${inlineMd(t.slice(4))}</h3>`;
      if (t.startsWith("## ")) return `<h2>${inlineMd(t.slice(3))}</h2>`;
      if (t.startsWith("- ") || t.startsWith("* ")) {
        const items = t.split("\n").map((l) => `<li>${inlineMd(l.replace(/^[-*]\s+/, ""))}</li>`).join("");
        return `<ul>${items}</ul>`;
      }
      return `<p>${inlineMd(t.replace(/\n/g, " "))}</p>`;
    })
    .join("\n");
}

function inlineMd(s) {
  return escapeHtml(s)
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>");
}

function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);
}

function formatShortDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function escapeHtml(str = "") {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
