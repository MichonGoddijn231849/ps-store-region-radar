import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const publicDir = join(__dirname, "public");
const port = Number(process.env.PORT || 4173);

const SONY_COUNTRY_SELECTOR = "https://www.playstation.com/country-selector/index.html";
const PS_STORE = "https://store.playstation.com/store/api/chihiro/00_09_000";
const PS_GRAPHQL = "https://web.np.playstation.com/api/graphql/v1/op";
const RATES_URL = "https://open.er-api.com/v6/latest/EUR";
const GRAPH_HASHES = {
  product: "a128042177bd93dd831164103d53b73ef790d56f51dae647064cb8f9d9fc9d1a",
  concept: "cc90404ac049d935afbd9968aef523da2b6723abfb9d586e5f77ebf7c5289006",
  pricing: "abcb311ea830e679fe2b697a27f755764535d825b24510ab1239a4ca3092bd09"
};

const CACHE_TTL = 1000 * 60 * 60;
const memo = new Map();

const currencyByCountry = {
  ae: "AED", ar: "ARS", at: "EUR", au: "AUD", be: "EUR", bg: "BGN",
  bh: "BHD", bo: "BOB", br: "BRL", ca: "CAD", ch: "CHF", cl: "CLP",
  cn: "CNY", co: "COP", cr: "CRC", cy: "EUR", cz: "CZK", de: "EUR",
  dk: "DKK", ec: "USD", es: "EUR", fi: "EUR", fr: "EUR", gb: "GBP",
  gr: "EUR", gt: "GTQ", hk: "HKD", hn: "HNL", hr: "EUR", hu: "HUF",
  id: "IDR", ie: "EUR", il: "ILS", in: "INR", is: "ISK", it: "EUR",
  jp: "JPY", kr: "KRW", kw: "KWD", lb: "USD", lu: "EUR", mt: "EUR",
  mx: "MXN", my: "MYR", ni: "USD", nl: "EUR", no: "NOK", nz: "NZD",
  om: "OMR", pa: "USD", pe: "PEN", ph: "PHP", pl: "PLN", pt: "EUR",
  py: "PYG", qa: "QAR", ro: "RON", rs: "RSD", ru: "RUB", sa: "SAR",
  se: "SEK", sg: "SGD", si: "EUR", sk: "EUR", sv: "USD", th: "THB",
  tr: "TRY", tw: "TWD", ua: "UAH", us: "USD", uy: "USD", vn: "VND",
  za: "ZAR"
};

const fallbackRegions = [
  ["Argentina", "es", "ar"], ["Australia", "en", "au"], ["Austria", "de", "at"],
  ["Bahrain", "en", "bh"], ["Belgium", "fr", "be"], ["Belgium", "nl", "be"],
  ["Brazil", "pt", "br"], ["Canada", "en", "ca"], ["Canada", "fr", "ca"],
  ["Chile", "es", "cl"], ["Colombia", "es", "co"], ["Costa Rica", "es", "cr"],
  ["Croatia", "hr", "hr"], ["Cyprus", "en", "cy"], ["Czech Republic", "cs", "cz"],
  ["Denmark", "da", "dk"], ["Finland", "fi", "fi"], ["France", "fr", "fr"],
  ["Germany", "de", "de"], ["Greece", "el", "gr"], ["Hong Kong", "en", "hk"],
  ["Hungary", "hu", "hu"], ["India", "en", "in"], ["Ireland", "en", "ie"],
  ["Italy", "it", "it"], ["Japan", "ja", "jp"], ["Korea", "ko", "kr"],
  ["Kuwait", "en", "kw"], ["Luxembourg", "fr", "lu"], ["Malaysia", "en", "my"],
  ["Mexico", "es", "mx"], ["Netherlands", "nl", "nl"], ["New Zealand", "en", "nz"],
  ["Norway", "no", "no"], ["Poland", "pl", "pl"], ["Portugal", "pt", "pt"],
  ["Romania", "ro", "ro"], ["Saudi Arabia", "en", "sa"], ["Singapore", "en", "sg"],
  ["South Africa", "en", "za"], ["Spain", "es", "es"], ["Sweden", "sv", "se"],
  ["Switzerland", "de", "ch"], ["Taiwan", "zh-hant", "tw"], ["Thailand", "th", "th"],
  ["Turkey", "tr", "tr"], ["Ukraine", "uk", "ua"], ["United Arab Emirates", "en", "ae"],
  ["United Kingdom", "en", "gb"], ["United States", "en", "us"]
].map(([name, language, country]) => regionRecord(name, language, country));

function regionRecord(name, language, country) {
  const locale = `${language}-${country}`;
  return {
    key: `${country}_${language}`,
    name,
    language,
    country,
    locale,
    currency: currencyByCountry[country] || "USD",
    storefront: `https://store.playstation.com/${locale}/`
  };
}

async function cached(key, loader, ttl = CACHE_TTL) {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.time < ttl) return hit.value;
  const value = await loader();
  memo.set(key, { time: Date.now(), value });
  return value;
}

async function getRegions() {
  return cached("regions", async () => {
    try {
      const html = await textFetch(SONY_COUNTRY_SELECTOR);
      const links = [...html.matchAll(/<a href="https:\/\/www\.playstation\.com\/([^/"#]+)\/">([^<]+)<\/a>/g)];
      const regions = links
        .map((match) => {
          const locale = match[1].toLowerCase();
          const parts = locale.split("-");
          const country = parts.at(-1);
          const language = parts.slice(0, -1).join("-");
          return regionRecord(decodeHtml(match[2]).trim(), language, country);
        })
        .filter((region) => /^[a-z]{2}$/.test(region.country) && region.language)
        .filter((region, index, all) => all.findIndex((item) => item.key === region.key) === index);
      return regions.length ? regions : fallbackRegions;
    } catch {
      return fallbackRegions;
    }
  });
}

async function getRates() {
  return cached("rates", async () => {
    const data = await jsonFetch(RATES_URL);
    return data.rates || { EUR: 1 };
  }, 1000 * 60 * 30);
}

async function searchStore(region, query, size = 10) {
  const url = `${PS_STORE}/tumbler/${region.country}/${region.language}/999/${encodeURIComponent(query)}?size=${size}&start=0`;
  const data = await jsonFetch(url);
  return Array.isArray(data.links) ? data.links : [];
}

async function getProduct(region, productId) {
  const url = `${PS_STORE}/container/${region.country.toUpperCase()}/${region.language}/999/${encodeURIComponent(productId)}`;
  return jsonFetch(url);
}

async function graphFetch(operationName, variables, hash, locale = "nl-NL") {
  const params = new URLSearchParams({
    operationName,
    variables: JSON.stringify(variables),
    extensions: JSON.stringify({ persistedQuery: { version: 1, sha256Hash: hash } })
  });
  const response = await fetch(`${PS_GRAPHQL}?${params.toString()}`, {
    headers: {
      "accept": "application/json",
      "content-type": "application/json",
      "x-apollo-operation-name": operationName,
      "apollo-require-preflight": "true",
      "x-psn-store-locale-override": locale,
      "origin": "https://store.playstation.com",
      "referer": "https://store.playstation.com/"
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.errors?.length) {
    const message = data.errors?.[0]?.message || `${response.status} ${response.statusText}`;
    throw new Error(message);
  }
  return data.data;
}

async function getGraphProduct(locale, productId) {
  const data = await graphFetch("metGetProductById", { productId }, GRAPH_HASHES.product, locale);
  return data.productRetrieve;
}

async function getGraphConcept(locale, conceptId) {
  const data = await graphFetch("metGetConceptById", { conceptId }, GRAPH_HASHES.concept, locale);
  return data.conceptRetrieve;
}

async function getGraphPricing(locale, conceptId) {
  const data = await graphFetch("metGetPricingDataByConceptId", { conceptId }, GRAPH_HASHES.pricing, locale);
  return data.conceptRetrieve;
}

async function textFetch(url) {
  const response = await fetch(url, {
    headers: {
      "accept": "text/html,application/json",
      "user-agent": "PS Store Region Radar/1.0"
    }
  });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  return response.text();
}

async function jsonFetch(url) {
  const response = await fetch(url, {
    headers: {
      "accept": "application/json",
      "user-agent": "PS Store Region Radar/1.0"
    }
  });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  return response.json();
}

function cleanActiveLocales(item) {
  return [...new Set(JSON.stringify(item?.activeLocales || []).match(/[a-z]{2,3}(?:-[a-z]{4})?_[A-Z]{2}/g) || [])]
    .map((locale) => locale.toLowerCase().replace("_", "-"));
}

function parseStoreLookup(input = "") {
  const value = input.trim();
  const conceptMatch = value.match(/(?:concept\/|^)(\d{5,})$/i);
  if (conceptMatch) return { type: "concept", id: conceptMatch[1] };

  const productMatch = value.match(/(?:product\/|^)([A-Z]{2}\d{4}-[A-Z0-9_]{9,}-[A-Z0-9_]{8,})/i);
  if (productMatch) return { type: "product", id: productMatch[1].toUpperCase() };

  return null;
}

function normalizeTitle(value = "") {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[™®©]/g, "")
    .replace(/\b(ps4|ps5|ps4 & ps5|playstation 4|playstation 5)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function editionWords(value = "") {
  const words = normalizeTitle(value).split(" ");
  return new Set(words.filter((word) => [
    "standard", "deluxe", "premium", "ultimate", "complete", "gold", "definitive",
    "collector", "bundle", "edition", "upgrade", "dlc", "pack", "pass"
  ].includes(word)));
}

function scoreCandidate(candidate, target) {
  const candidateTitle = normalizeTitle(candidate.name);
  const targetTitle = normalizeTitle(target.name);
  let score = 0;

  if (candidate.id === target.id) score += 1000;
  if (candidateTitle === targetTitle) score += 450;
  if (candidateTitle.includes(targetTitle) || targetTitle.includes(candidateTitle)) score += 160;

  const candidateTokens = new Set(candidateTitle.split(" ").filter(Boolean));
  const targetTokens = targetTitle.split(" ").filter(Boolean);
  const overlap = targetTokens.filter((token) => candidateTokens.has(token)).length;
  score += overlap * 18;

  const selectedType = target.gameContentKey || target.gameContentType || "";
  const candidateType = candidate.gameContentTypesList?.[0]?.key || candidate.game_contentType || "";
  if (selectedType && candidateType && selectedType === candidateType) score += 45;

  const selectedEditions = editionWords(target.name);
  const candidateEditions = editionWords(candidate.name);
  for (const word of selectedEditions) {
    score += candidateEditions.has(word) ? 18 : -28;
  }
  for (const word of candidateEditions) {
    if (!selectedEditions.has(word)) score -= 14;
  }

  if (/add.?on|currency|points|coins|token|soundtrack|artbook/i.test(candidate.name)) score -= 80;
  return score;
}

function chooseCandidate(candidates, target) {
  const scored = candidates
    .map((candidate) => ({ candidate, score: scoreCandidate(candidate, target) }))
    .sort((a, b) => b.score - a.score);
  const best = scored[0];
  if (!best || best.score < 120) return null;
  return { ...best.candidate, matchScore: best.score };
}

function minorDigits(currency) {
  if (["BHD", "KWD", "OMR"].includes(currency)) return 3;
  if (["CLP", "HUF", "IDR", "ISK", "JPY", "KRW", "PYG", "TWD", "VND"].includes(currency)) return 0;
  return 2;
}

function currencyFromDisplay(display = "", fallbackCurrency) {
  const value = display.trim();
  if (/US\$/i.test(value)) return "USD";
  if (/CA\$/i.test(value)) return "CAD";
  if (/AU\$/i.test(value)) return "AUD";
  if (/NZ\$/i.test(value)) return "NZD";
  if (/HK\$/i.test(value)) return "HKD";
  if (/NT\$/i.test(value)) return "TWD";
  if (/S\$/i.test(value)) return "SGD";
  if (/^\$/.test(value) && !["AUD", "CAD", "HKD", "NZD", "SGD"].includes(fallbackCurrency)) return "USD";
  if (/CHF/i.test(value)) return "CHF";
  if (/Rs|₹/i.test(value)) return "INR";
  if (/Rp/i.test(value)) return "IDR";
  if (/^R\s/.test(value)) return "ZAR";
  if (/Ft/i.test(value)) return "HUF";
  if (/zł/i.test(value)) return "PLN";
  if (/Kč/i.test(value)) return "CZK";
  if (/lei/i.test(value)) return "RON";
  if (/лв/i.test(value)) return "BGN";
  if (/₺|TL/i.test(value)) return "TRY";
  if (/₩/i.test(value)) return "KRW";
  if (/¥/i.test(value) && fallbackCurrency !== "CNY") return "JPY";
  if (/€/.test(value)) return "EUR";
  if (/£/.test(value)) return "GBP";
  return fallbackCurrency;
}

function amountFromDisplay(display, currency, fallbackPrice) {
  if (!display) return null;
  if (/free|gratuit|gratis|included|incluido|inclus|inbegrepen/i.test(display)) return 0;

  const digits = minorDigits(currency);
  const numeric = display.replace(/[^\d.,]/g, "");
  if (!numeric) return null;

  if (digits === 0) return Number(numeric.replace(/[^\d]/g, ""));

  const comma = numeric.lastIndexOf(",");
  const dot = numeric.lastIndexOf(".");
  const decimalIndex = Math.max(comma, dot);

  if (decimalIndex >= 0) {
    const after = numeric.slice(decimalIndex + 1).replace(/[^\d]/g, "");
    if (after.length !== digits) {
      return Number(numeric.replace(/[^\d]/g, ""));
    }
    const whole = numeric.slice(0, decimalIndex).replace(/[^\d]/g, "") || "0";
    const fraction = after.padEnd(digits, "0").slice(0, digits);
    return Number(`${whole}.${fraction}`);
  }

  if (Number.isFinite(fallbackPrice)) return fallbackPrice / Math.pow(10, digits);
  return Number(numeric);
}

function eurValue(amount, currency, rates) {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return null;
  if (currency === "EUR") return amount;
  const rate = rates[currency];
  if (!rate) return null;
  return amount / rate;
}

function productUrl(region, productId) {
  return `https://store.playstation.com/${region.locale}/product/${productId}`;
}

function conceptUrl(region, conceptId) {
  return `https://store.playstation.com/${region.locale}/concept/${conceptId}`;
}

function graphImage(product) {
  return product?.media?.find((item) => item.role === "MASTER")?.url
    || product?.media?.find((item) => item.role === "GAMEHUB_COVER_ART")?.url
    || product?.media?.find((item) => item.type === "IMAGE")?.url
    || "";
}

function graphPrice(product) {
  return product?.price || product?.mobilectas?.find((cta) => cta.price)?.price || null;
}

function graphProductsFromConcept(concept) {
  const products = concept?.selectableProducts?.purchasableProducts || [];
  const defaultProduct = concept?.defaultProduct ? [concept.defaultProduct] : [];
  return [...products, ...defaultProduct].filter((product, index, all) =>
    product?.id && all.findIndex((item) => item?.id === product.id) === index
  );
}

function serializeGame(item) {
  return {
    id: item.id,
    name: item.name,
    provider: item.provider_name || "",
    image: item.images?.find((image) => image.type === 10)?.url || item.images?.[0]?.url || "",
    platforms: item.playable_platform || [],
    contentType: item.game_contentType || item.gameContentTypesList?.[0]?.name || "",
    gameContentKey: item.gameContentTypesList?.[0]?.key || "",
    price: item.default_sku?.display_price || "",
    raw: {
      activeLocales: cleanActiveLocales(item),
      gameContentKey: item.gameContentTypesList?.[0]?.key || ""
    }
  };
}

function serializeGraphGame(product, concept, locale) {
  const price = graphPrice(product);
  return {
    id: product.id,
    conceptId: concept.id || product.concept?.id,
    name: product.name || product.invariantName,
    provider: product.publisherName || product.concept?.publisherName || "",
    image: graphImage(product) || graphImage(product.concept),
    platforms: product.platforms || [],
    contentType: product.localizedStoreDisplayClassification || product.storeDisplayClassification || "",
    gameContentKey: product.storeDisplayClassification || product.subType || "",
    price: price?.discountedPrice || price?.basePrice || "",
    raw: {
      activeLocales: [locale.toLowerCase()],
      gameContentKey: product.storeDisplayClassification || product.subType || "",
      conceptId: concept.id || product.concept?.id,
      source: "graphql"
    }
  };
}

function serializePrice(region, item, rates, matchType) {
  const sku = item.default_sku || {};
  const currency = currencyFromDisplay(sku.display_price, region.currency);
  const amount = amountFromDisplay(sku.display_price, currency, sku.price);
  const eur = eurValue(amount, currency, rates);
  return {
    region: region.name,
    locale: region.locale,
    country: region.country.toUpperCase(),
    currency,
    localPrice: sku.display_price || "No price",
    amount,
    eur,
    matchType,
    matchScore: item.matchScore || null,
    title: item.name,
    productId: item.id,
    url: productUrl(region, item.id)
  };
}

function serializeGraphPrice(region, product, conceptId, rates, matchType) {
  const price = graphPrice(product);
  const currency = price?.currencyCode || region.currency;
  const display = price?.discountedPrice || price?.basePrice || "No price";
  const digits = minorDigits(currency);
  const parsedDisplay = amountFromDisplay(display, currency, null);
  const value = parsedDisplay !== null
    ? parsedDisplay
    : Number.isFinite(price?.discountedValue)
      ? price.discountedValue / Math.pow(10, digits)
      : null;
  return {
    region: region.name,
    locale: region.locale,
    country: region.country.toUpperCase(),
    currency,
    localPrice: display,
    amount: value,
    eur: eurValue(value, currency, rates),
    matchType,
    matchScore: product.matchScore || null,
    title: product.name || product.invariantName,
    productId: product.id,
    url: product.id ? productUrl(region, product.id) : conceptUrl(region, conceptId)
  };
}

async function compareRegion(region, target, activeLocaleSet, rates) {
  try {
    if (target.conceptId) {
      const concept = await getGraphPricing(region.locale, target.conceptId);
      const products = graphProductsFromConcept(concept);
      const choice = chooseCandidate(products, target) || products[0];
      if (!choice || !graphPrice(choice)) {
        return { region: region.name, locale: region.locale, country: region.country.toUpperCase(), currency: region.currency, status: "not found" };
      }
      const matchType = choice.id === target.id ? "same edition" : "concept edition";
      return serializeGraphPrice(region, choice, target.conceptId, rates, matchType);
    }

    if (target.id && activeLocaleSet.has(region.locale)) {
      const direct = await getProduct(region, target.id);
      if (direct?.default_sku) return serializePrice(region, direct, rates, "exact locale");
    }

    const candidates = await searchStore(region, target.name, 10);
    const choice = chooseCandidate(candidates, target);
    if (!choice) {
      return { region: region.name, locale: region.locale, country: region.country.toUpperCase(), currency: region.currency, status: "not found" };
    }
    const matchType = choice.id === target.id ? "exact id" : "title match";
    return serializePrice(region, choice, rates, matchType);
  } catch (error) {
    return {
      region: region.name,
      locale: region.locale,
      country: region.country.toUpperCase(),
      currency: region.currency,
      status: "error",
      error: error.message
    };
  }
}

async function mapLimit(items, limit, mapper) {
  const output = new Array(items.length);
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = index++;
      output[current] = await mapper(items[current], current);
    }
  });
  await Promise.all(workers);
  return output;
}

async function handleApi(url, response) {
  if (url.pathname === "/api/regions") {
    return sendJson(response, { regions: await getRegions() });
  }

  if (url.pathname === "/api/search") {
    const query = (url.searchParams.get("q") || "").trim();
    const country = (url.searchParams.get("country") || "nl").toLowerCase();
    const language = (url.searchParams.get("language") || "nl").toLowerCase();
    if (query.length < 2) return sendJson(response, { games: [] });
    const region = regionRecord("Search region", language, country);
    const locale = `${language}-${country}`;
    const lookup = parseStoreLookup(query);
    if (lookup?.type === "concept") {
      const concept = await getGraphPricing(locale, lookup.id);
      const games = graphProductsFromConcept(concept).map((product) => serializeGraphGame(product, concept, locale));
      return sendJson(response, { games, source: "graphql" });
    }
    if (lookup?.type === "product") {
      const product = await getGraphProduct(locale, lookup.id);
      const conceptId = product?.concept?.id;
      if (!conceptId) return sendJson(response, { games: [serializeGraphGame(product, product?.concept || {}, locale)], source: "graphql" });
      const concept = await getGraphPricing(locale, conceptId);
      const games = graphProductsFromConcept(concept).map((item) => serializeGraphGame(item, concept, locale));
      return sendJson(response, { games, source: "graphql" });
    }

    try {
      const games = (await searchStore(region, query, 12)).map(serializeGame);
      return sendJson(response, { games, source: "chihiro" });
    } catch (error) {
      return sendJson(response, {
        games: [],
        source: "blocked",
        notice: "Sony blocked the live text-search endpoint from this network. Paste a PlayStation Store product or concept URL instead, for example https://store.playstation.com/nl-nl/concept/10010877."
      });
    }
  }

  if (url.pathname === "/api/compare") {
    const target = {
      id: url.searchParams.get("id") || "",
      conceptId: url.searchParams.get("conceptId") || "",
      name: url.searchParams.get("name") || "",
      gameContentKey: url.searchParams.get("contentKey") || "",
      activeLocales: (url.searchParams.get("activeLocales") || "").split(",").filter(Boolean)
    };
    if (!target.name) return sendJson(response, { error: "Missing game name" }, 400);

    const [regions, rates] = await Promise.all([getRegions(), getRates()]);
    const activeLocaleSet = new Set(target.activeLocales);
    const results = await mapLimit(regions, 8, (region) => compareRegion(region, target, activeLocaleSet, rates));
    const priced = results
      .filter((item) => item.eur !== null && item.eur !== undefined)
      .sort((a, b) => a.eur - b.eur);
    const unavailable = results.filter((item) => item.eur === null || item.eur === undefined);
    return sendJson(response, {
      fetchedAt: new Date().toISOString(),
      ratesBase: "EUR",
      totalRegions: regions.length,
      priced,
      unavailable
    });
  }

  return false;
}

function decodeHtml(value) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&ouml;/g, "ö")
    .replace(/&eacute;/g, "é")
    .replace(/&#x27;/g, "'");
}

function sendJson(response, body, status = 200) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  response.end(JSON.stringify(body));
  return true;
}

async function serveStatic(pathname, response) {
  const safePath = normalize(pathname === "/" ? "/index.html" : pathname).replace(/^(\.\.[/\\])+/, "");
  const filePath = join(publicDir, safePath);
  if (!filePath.startsWith(publicDir)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  try {
    const file = await readFile(filePath);
    const type = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".svg": "image/svg+xml"
    }[extname(filePath)] || "application/octet-stream";
    response.writeHead(200, { "content-type": type });
    response.end(file);
  } catch {
    response.writeHead(404);
    response.end("Not found");
  }
}

export async function requestHandler(request, response) {
  const url = new URL(request.url, `http://${request.headers.host}`);
  try {
    if (url.pathname.startsWith("/api/")) {
      const handled = await handleApi(url, response);
      if (handled) return;
    }
    await serveStatic(url.pathname, response);
  } catch (error) {
    sendJson(response, { error: error.message }, 500);
  }
}

if (!process.env.VERCEL) {
  createServer(requestHandler).listen(port, () => {
    console.log(`PS Store Region Radar running at http://localhost:${port}`);
  });
}
