// GridReady — Client-Side Interactivity (Navigation + Backup Wattage Calculator)

document.addEventListener("DOMContentLoaded", () => {
  initMobileNav();
  initBackupCalculator();
});

function initMobileNav() {
  const toggle = document.getElementById("mobile-nav-toggle");
  const nav = document.getElementById("primary-nav");
  if (!toggle || !nav) return;

  toggle.addEventListener("click", () => {
    const isOpen = nav.classList.toggle("is-open");
    toggle.setAttribute("aria-expanded", String(isOpen));
    toggle.textContent = isOpen ? "Close" : "Menu";
  });
}

function initBackupCalculator() {
  const form = document.getElementById("backup-calculator-form");
  if (!form) return;

  const hoursInput = document.getElementById("outage-hours");
  const hoursDisplay = document.getElementById("outage-hours-val");
  const totalWhEl = document.getElementById("calc-total-wh");
  const recommendedWhEl = document.getElementById("calc-rec-wh");
  const runningWattsEl = document.getElementById("calc-running-watts");
  const surgeWattsEl = document.getElementById("calc-surge-watts");
  const recommendationBox = document.getElementById("calc-recommendation-card");

  const products = window.__GRIDREADY_AFFILIATES__ || [];

  function recalculate() {
    const hours = Number(hoursInput.value) || 24;
    hoursDisplay.textContent = `${hours} hours`;

    const checked = form.querySelectorAll('input[name="appliance"]:checked');
    let continuousWatts = 0;
    let avgHourlyWh = 0;
    let maxSurgeAdd = 0;

    checked.forEach((input) => {
      const watts = Number(input.dataset.watts || 0);
      const duty = Number(input.dataset.duty || 1);
      const surge = Number(input.dataset.surge || watts);

      continuousWatts += watts;
      avgHourlyWh += watts * duty;
      const surgeDelta = Math.max(0, surge - watts);
      if (surgeDelta > maxSurgeAdd) {
        maxSurgeAdd = surgeDelta;
      }
    });

    const totalWhNeeded = Math.round(avgHourlyWh * hours);
    // Account for ~85% AC inverter efficiency
    const ratedCapacityNeeded = Math.round(totalWhNeeded / 0.85);
    const peakSurgeNeeded = Math.round(continuousWatts + maxSurgeAdd);

    totalWhEl.textContent = `${totalWhNeeded.toLocaleString()} Wh`;
    recommendedWhEl.textContent = `${ratedCapacityNeeded.toLocaleString()} Wh`;
    runningWattsEl.textContent = `${continuousWatts.toLocaleString()} W`;
    surgeWattsEl.textContent = `${peakSurgeNeeded.toLocaleString()} W`;

    renderRecommendation(ratedCapacityNeeded, continuousWatts, peakSurgeNeeded, products, recommendationBox);
  }

  form.addEventListener("input", recalculate);
  form.addEventListener("change", recalculate);
  recalculate();
}

function renderRecommendation(ratedWh, continuousW, surgeW, products, container) {
  if (!container) return;

  if (ratedWh <= 0) {
    container.innerHTML = `<p style="margin:0;color:var(--ink-muted);font-size:0.9rem;">Select at least one appliance on the left to see a recommended LiFePO4 battery tier.</p>`;
    return;
  }

  const sorted = [...products].sort((a, b) => a.capacityWh - b.capacityWh);
  const match =
    sorted.find(
      (p) => p.capacityWh >= ratedWh && p.outputWatts >= continuousW && p.surgeWatts >= surgeW
    ) || sorted[sorted.length - 1];

  if (!match) return;

  const needsExpansion = ratedWh > match.capacityWh || continuousW > match.outputWatts;
  const note = needsExpansion
    ? `<p style="font-size:0.84rem;color:var(--accent-amber);margin:0.65rem 0 0;"><strong>High load note:</strong> Your load exceeds a single portable unit. Pair this system with expansion batteries or 400W–800W solar panels.</p>`
    : `<p style="font-size:0.84rem;color:var(--accent-teal);margin:0.65rem 0 0;"><strong>Good fit:</strong> Handles your estimated ${ratedWh.toLocaleString()} Wh battery requirement and ${surgeW.toLocaleString()} W startup surge.</p>`;

  container.innerHTML = `
    <div class="affiliate-card__brand">${escapeHtml(match.brand)} · Recommended Match</div>
    <h3 class="affiliate-card__name">${escapeHtml(match.name)}</h3>
    <div class="affiliate-card__specs">${match.capacityWh.toLocaleString()} Wh ${escapeHtml(match.batteryChemistry)} · ${match.outputWatts.toLocaleString()}W AC (${match.surgeWatts.toLocaleString()}W surge)</div>
    <p class="affiliate-card__best">${escapeHtml(match.bestFor)}</p>
    <div class="affiliate-card__footer">
      <span class="affiliate-card__price">Est. ${escapeHtml(match.priceEstimate)}</span>
      <a class="btn btn--affiliate" href="${escapeHtml(match.affiliateUrl)}" target="_blank" rel="sponsored nofollow noopener">${escapeHtml(match.merchantLabel)}</a>
    </div>
    ${note}
    <p style="font-size:0.74rem;color:var(--ink-muted);margin:0.75rem 0 0;">Affiliate link — we may earn a commission at no extra cost to you.</p>
  `;
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
