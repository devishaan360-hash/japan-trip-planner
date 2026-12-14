// Japan Trip Planner: static site + live price API (SerpApi: Google Flights / Google Hotels).
// The SerpApi key is read from the SERPAPI_KEY environment variable and never sent to the browser.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const KEY = process.env.SERPAPI_KEY || '';
const PORT = process.env.PORT || 3000;
const TTL = 12 * 3600 * 1000;              // cache each search for 12 hours to save SerpApi quota
const cache = new Map();
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

// Only these airports and cities can be searched, so the key cannot be used for anything else.
const AIRPORTS = new Set(['RPR', 'DEL', 'BOM', 'CCU', 'BLR', 'KIX', 'HND', 'NRT']);
const CITIES = {
  osaka: 'Osaka', kyoto: 'Kyoto', nagoya: 'Nagoya', takayama: 'Takayama ryokan', kanazawa: 'Kanazawa',
  hakone: 'Hakone ryokan', fuji: 'Fujikawaguchiko', tokyo: 'Tokyo Shinjuku',
};
const isDate = (s) => /^20\d\d-\d\d-\d\d$/.test(s || '');

async function serp(params) {
  const q = new URLSearchParams({ ...params, currency: 'INR', gl: 'in', hl: 'en', api_key: KEY });
  const cacheKey = JSON.stringify(params);
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < TTL) return hit.data;
  const r = await fetch('https://serpapi.com/search.json?' + q, { signal: AbortSignal.timeout(45000) });
  const data = await r.json();
  if (!r.ok || data.error) throw new Error(data.error || 'SerpApi error ' + r.status);
  cache.set(cacheKey, { at: Date.now(), data });
  return data;
}

function cheapest(data) {
  const all = [...(data.best_flights || []), ...(data.other_flights || [])].filter((f) => f.price);
  if (!all.length) return null;
  all.sort((a, b) => a.price - b.price);
  const f = all[0];
  const legs = f.flights || [];
  return {
    price: f.price,
    airline: [...new Set(legs.map((l) => l.airline))].join(' + '),
    stops: Math.max(0, legs.length - 1),
    minutes: f.total_duration || null,
    lowest: data.price_insights?.lowest_price ?? null,
    typical: data.price_insights?.typical_price_range ?? null,
  };
}

// GET /api/flights?from=DEL&to=KIX&back_from=HND&back_to=DEL&out=2027-02-25&back=2027-03-09
async function flights(p) {
  const { from, to, back_from = to, back_to = from, out, back } = p;
  if (![from, to, back_from, back_to].every((a) => AIRPORTS.has(a)) || !isDate(out) || !isDate(back)) throw new Error('bad request');
  const roundTrip = from === back_to && to === back_from;
  const params = roundTrip
    ? { engine: 'google_flights', type: '1', departure_id: from, arrival_id: to, outbound_date: out, return_date: back, adults: '1' }
    : { engine: 'google_flights', type: '3', adults: '1',
        multi_city_json: JSON.stringify([{ departure_id: from, arrival_id: to, date: out }, { departure_id: back_from, arrival_id: back_to, date: back }]) };
  const best = cheapest(await serp(params));
  if (!best) throw new Error('no flights found');
  return { ...best, roundTrip, perPerson: true, at: new Date().toISOString(),
    link: `https://www.google.com/travel/flights?q=${encodeURIComponent(`Flights from ${from} to ${to} on ${out} returning from ${back_from} on ${back}`)}` };
}

// GET /api/stays?city=osaka&checkin=2027-02-26&checkout=2027-02-28&adults=2&type=hotel|rental
async function stays(p) {
  const { city, checkin, checkout, adults = '2', type = 'hotel' } = p;
  if (!CITIES[city] || !isDate(checkin) || !isDate(checkout) || !/^[1-6]$/.test(adults)) throw new Error('bad request');
  const rental = type === 'rental';
  const params = { engine: 'google_hotels', q: CITIES[city] + (rental ? '' : ' hotels'), check_in_date: checkin, check_out_date: checkout, adults };
  if (rental) params.vacation_rentals = 'true';
  const data = await serp(params);
  const nights = Math.max(1, Math.round((Date.parse(checkout) - Date.parse(checkin)) / 864e5));
  const props = (data.properties || []).map((x) => {
    const total = x.total_rate?.extracted_lowest;
    const night = total ? total / nights : x.rate_per_night?.extracted_lowest;
    return { name: x.name, night, stars: x.extracted_hotel_class || null, rating: x.overall_rating || null, link: x.link || null };
  }).filter((x) => x.night > 0);
  const median = (arr) => { const v = arr.map((x) => x.night).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
  const pick = (arr) => arr.sort((a, b) => (b.rating || 0) - (a.rating || 0)).slice(0, 3);
  const out = { type, city, nights, count: props.length, at: new Date().toISOString(), median: median(props), examples: pick([...props]) };
  if (!rental) {
    out.tiers = [3, 4, 5].map((s) => { const g = props.filter((x) => s === 3 ? x.stars && x.stars <= 3 : x.stars === s); return { stars: s, median: median(g), count: g.length, examples: pick(g) }; });
  }
  return out;
}

const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'content-type': type, 'cache-control': type.startsWith('application/json') ? 'no-store' : 'public, max-age=300' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/status') return send(res, 200, { live: !!KEY, cacheHours: TTL / 3600000 });
    if (url.pathname === '/api/flights' || url.pathname === '/api/stays') {
      if (!KEY) return send(res, 503, { error: 'SERPAPI_KEY is not set on the server' });
      const p = Object.fromEntries(url.searchParams);
      return send(res, 200, url.pathname === '/api/flights' ? await flights(p) : await stays(p));
    }
    const path = normalize(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^(\.\.[/\\])+/, '');
    const file = join(ROOT, path);
    if (!file.startsWith(ROOT)) return send(res, 403, 'Forbidden', 'text/plain');
    return send(res, 200, await readFile(file), TYPES[extname(file)] || 'application/octet-stream');
  } catch (e) {
    if (e.code === 'ENOENT') return send(res, 404, 'Not found', 'text/plain');
    return send(res, e.message === 'bad request' ? 400 : 502, { error: e.message });
  }
}).listen(PORT, () => console.log(`Japan Trip Planner on :${PORT} (live prices ${KEY ? 'on' : 'off'})`));
