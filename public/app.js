const form = document.querySelector("#searchForm");
const queryInput = document.querySelector("#queryInput");
const localeSelect = document.querySelector("#localeSelect");
const gameResults = document.querySelector("#gameResults");
const searchCount = document.querySelector("#searchCount");
const selectedGame = document.querySelector("#selectedGame");
const priceRows = document.querySelector("#priceRows");
const regionCount = document.querySelector("#regionCount");
const summary = document.querySelector("#summary");
const ratePill = document.querySelector("#ratePill");

let selectedId = "";

const euro = new Intl.NumberFormat("en-IE", {
  style: "currency",
  currency: "EUR",
  maximumFractionDigits: 2
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  await runSearch();
});

async function runSearch() {
  const query = queryInput.value.trim();
  if (query.length < 2) return;

  setLoading(true);
  gameResults.innerHTML = skeletonRows("Searching PlayStation Store...");
  searchCount.textContent = "Searching";

  try {
    const [country, language] = localeSelect.value.split("|");
    const data = await fetchJson(`/api/search?q=${encodeURIComponent(query)}&country=${country}&language=${language}`);
    searchCount.textContent = data.notice ? "Notice" : String(data.games.length);
    renderGames(data.games);
    if (data.notice) {
      gameResults.innerHTML = `<p class="empty">${escapeHtml(data.notice)}</p>`;
      resetSelected(data.notice);
      return;
    }
    if (data.games[0]) {
      await selectGame(data.games[0]);
    }
  } catch (error) {
    gameResults.innerHTML = `<p class="empty">${escapeHtml(error.message)}</p>`;
    searchCount.textContent = "Error";
  } finally {
    setLoading(false);
  }
}

function renderGames(games) {
  if (!games.length) {
    gameResults.innerHTML = `<p class="empty">No games found in this storefront.</p>`;
    return;
  }

  gameResults.innerHTML = games.map((game) => `
    <button class="game-button" data-id="${escapeHtml(game.id)}">
      ${game.image ? `<img class="thumb" alt="" src="${escapeHtml(game.image)}">` : `<span class="thumb"></span>`}
      <span class="game-meta">
        <strong>${escapeHtml(game.name)}</strong>
        <span>${escapeHtml([game.contentType, game.price, game.platforms.join(" / ")].filter(Boolean).join(" • "))}</span>
      </span>
    </button>
  `).join("");

  for (const button of gameResults.querySelectorAll(".game-button")) {
    const game = games.find((item) => item.id === button.dataset.id);
    button.addEventListener("click", () => selectGame(game));
  }
}

async function selectGame(game) {
  selectedId = game.id;
  for (const button of gameResults.querySelectorAll(".game-button")) {
    button.classList.toggle("active", button.dataset.id === selectedId);
  }

  selectedGame.style.setProperty("--art", game.image ? `url("${game.image}")` : "none");
  selectedGame.innerHTML = `
    ${game.image ? `<img class="cover" alt="" src="${escapeHtml(game.image)}">` : `<span class="cover-slot"></span>`}
    <div>
      <p class="muted">${escapeHtml([game.provider, game.contentType, game.platforms.join(" / ")].filter(Boolean).join(" • "))}</p>
      <h2>${escapeHtml(game.name)}</h2>
    </div>
  `;

  await compareGame(game);
}

async function compareGame(game) {
  regionCount.textContent = "Scanning";
  priceRows.innerHTML = `<tr><td colspan="5" class="empty">Scanning every PlayStation storefront...</td></tr>`;
  renderSummary();
  setLoading(true);

  const params = new URLSearchParams({
    id: game.id,
    conceptId: game.raw?.conceptId || game.conceptId || "",
    name: game.name,
    contentKey: game.raw?.gameContentKey || game.gameContentKey || "",
    activeLocales: (game.raw?.activeLocales || []).join(",")
  });

  try {
    const data = await fetchJson(`/api/compare?${params.toString()}`);
    renderPrices(data);
  } catch (error) {
    priceRows.innerHTML = `<tr><td colspan="5" class="empty">${escapeHtml(error.message)}</td></tr>`;
    regionCount.textContent = "Error";
  } finally {
    setLoading(false);
  }
}

function resetSelected(message) {
  selectedGame.style.setProperty("--art", "none");
  selectedGame.innerHTML = `
    <span class="cover-slot"></span>
    <div>
      <p class="muted">${escapeHtml(message)}</p>
      <h2>No game selected</h2>
    </div>
  `;
  regionCount.textContent = "Waiting";
  renderSummary();
  priceRows.innerHTML = `<tr><td colspan="5" class="empty">Paste a PlayStation Store product or concept URL to compare regional prices.</td></tr>`;
}

function renderPrices(data) {
  regionCount.textContent = `${data.priced.length} / ${data.totalRegions}`;
  ratePill.textContent = `Rates updated ${formatTime(data.fetchedAt)}`;
  renderSummary(data);

  if (!data.priced.length) {
    priceRows.innerHTML = `<tr><td colspan="5" class="empty">No priced storefronts were found for this result.</td></tr>`;
    return;
  }

  priceRows.innerHTML = data.priced.map((row, index) => `
    <tr>
      <td class="rank">#${index + 1}</td>
      <td>
        <span class="store">
          <a href="${escapeHtml(row.url)}" target="_blank" rel="noreferrer">${escapeHtml(row.region)}</a>
          <span>${escapeHtml(row.locale)} • ${escapeHtml(row.country)} • ${escapeHtml(row.title || "")}</span>
        </span>
      </td>
      <td>${escapeHtml(row.localPrice)} <span class="match">${escapeHtml(row.currency)}</span></td>
      <td class="eur">${euro.format(row.eur)}</td>
      <td><span class="status">${escapeHtml(row.matchType || "match")}</span></td>
    </tr>
  `).join("");
}

function renderSummary(data) {
  const cheapest = data?.priced?.[0];
  const priced = data?.priced?.length;
  const total = data?.totalRegions;

  summary.innerHTML = `
    <div>
      <span>Cheapest</span>
      <strong>${cheapest ? euro.format(cheapest.eur) : "--"}</strong>
    </div>
    <div>
      <span>Priced stores</span>
      <strong>${priced !== undefined ? `${priced}/${total}` : "--"}</strong>
    </div>
    <div>
      <span>Updated</span>
      <strong>${data?.fetchedAt ? formatTime(data.fetchedAt) : "--"}</strong>
    </div>
  `;
}

async function fetchJson(url) {
  const response = await fetch(url);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || response.statusText);
  return data;
}

function skeletonRows(text) {
  return `<p class="empty">${escapeHtml(text)}</p>`;
}

function setLoading(value) {
  document.body.classList.toggle("loading", value);
}

function formatTime(value) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(new Date(value));
}

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

runSearch();
