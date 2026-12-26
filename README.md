# GridReady — U.S. Home Backup Power & Solar News (100% GitHub-Native)

An independent, fast, zero-dependency static news & affiliate publication built to run **100% on GitHub** (\$0 hosting on GitHub Pages + automated daily 5W1H research drafts via GitHub Actions Pull Requests).

## Architecture Overview

1. **Static Site Generator (`scripts/build.mjs`)**: Zero external npm packages. Compiles Markdown articles & buying guides into pure HTML/CSS/JS with `NewsArticle` JSON-LD, `news-sitemap.xml`, `sitemap.xml`, `rss.xml`, and an interactive **Backup Wattage & Runtime Calculator**.
2. **Journalistic Ethics Safety Gate**: Any article with `status: "draft"` or `verifiedByHuman: false` is **automatically skipped** during build so unverified AI text can never be published accidentally.
3. **Automated 5W1H Newsroom (`scripts/fetch_and_draft.py`)**: Checks live U.S. Google Trends + official primary RSS feeds (U.S. EIA, SEIA, DOE, NREL), generates a strictly grounded 5W1H draft, and opens a **Draft Pull Request** on GitHub with a human fact-check checklist.

---

## Quickstart: Deploy on GitHub in 5 Minutes (Panduan Cepat)

### 1. Push ke Repository GitHub Baru
Buat repo baru di GitHub (misalnya `gridready-news`), lalu jalankan:
```bash
git remote add origin https://github.com/<USERNAME>/gridready-news.git
git branch -M main
git push -u origin main
```

### 2. Aktifkan GitHub Pages (Gratis)
1. Buka repo di GitHub → **Settings** → **Pages**.
2. Di **Build and deployment → Source**, pilih **GitHub Actions**.
3. Workflow `Build & Deploy to GitHub Pages` akan otomatis jalan dan website langsung live di `https://<USERNAME>.github.io/gridready-news/`.
4. *(Opsional untuk AdSense & Google News)* Hubungkan **Custom Domain** (misalnya `gridreadynews.com`) di Settings → Pages, lalu update `siteUrl` di `config/site.json`.

### 3. Aktifkan Automated Daily 5W1H Draft PR
1. Buka **Settings → Secrets and variables → Actions → New repository secret**.
2. Tambahkan salah satu API key:
   - `GEMINI_API_KEY` *(Direkomendasikan — tersedia free tier dari Google AI Studio)*, atau
   - `OPENAI_API_KEY`
3. Buka **Settings → Actions → General → Workflow permissions**, aktifkan **Read and write permissions** dan centang **Allow GitHub Actions to create and approve pull requests**.
4. Test langsung dari tab **Actions → Daily AI 5W1H Draft PR → Run workflow**.

### 4. Review & Publish (Human-in-the-Loop)
Setiap kali draft PR masuk:
1. Buka PR di GitHub (bisa dari HP atau laptop).
2. Cek fakta, angka, tanggal, dan link sumber asli sesuai checklist di deskripsi PR.
3. Edit file `.md` langsung di GitHub: tambahkan 1–2 kalimat analisis original, lalu ubah:
   ```yaml
   status: "published"
   verifiedByHuman: true
   ```
4. Klik **Ready for review → Merge pull request** — situs otomatis ter-update dalam ~30 detik!

### 5. Aktifkan AdSense & Link Affiliate Anda
- **Profil Penulis & Email:** Edit `config/site.json` (ganti nama penulis dengan nama asli Anda untuk transparansi Google News).
- **Google AdSense:** Setelah punya 25–40 artikel terverifikasi dan disetujui AdSense, masukkan `adsensePublisherId` (`ca-pub-...`) dan slot ID di `config/site.json`.
- **Link Affiliate:** Ganti `affiliateUrl` di `data/affiliates.json` dengan link affiliate resmi Anda (EcoFlow, Anker SOLIX, BLUETTI, Jackery, atau Amazon Associates).

---

## Local Commands

```bash
npm run build        # Build static site into dist/
npm run dev          # Preview locally on port 4173
npm run draft:dry    # Test live U.S. Google Trends + Official RSS matching (no API key needed)
```
