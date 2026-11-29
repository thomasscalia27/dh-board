// Deal Hunter dashboard — plain JavaScript, no frameworks.
// 1. Download deals.json (encrypted). 2. Ask for the passphrase and decrypt it
//    in the browser. 3. Draw the cards, filters, watchlist and footer.
// Stars and hidden deals are saved in this browser's localStorage only.

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};

let DATA = null;
const state = { person: "", starred: new Set(store.get("starred", [])), hidden: new Set(store.get("hidden", [])) };

// ---------- decryption (mirror of hunter/build_site.py) ----------
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function decrypt(blob, passphrase) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: b64(blob.salt), iterations: blob.iter, hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(blob.iv) }, key, b64(blob.data));
  return JSON.parse(new TextDecoder().decode(plain));
}

async function load() {
  let blob;
  try {
    const r = await fetch("deals.json?t=" + Date.now(), { cache: "no-store" });
    blob = await r.json();
  } catch {
    document.body.textContent = "No data yet — the first run hasn't finished.";
    return;
  }
  if (blob.v === 0) return start(blob.plain); // local unencrypted preview
  const saved = store.get("pass", null);
  if (saved) {
    try { return start(await decrypt(blob, saved)); } catch { store.del("pass"); }
  }
  $("lock").hidden = false;
  $("lock-form").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const data = await decrypt(blob, $("pass").value);
      if ($("remember").checked) store.set("pass", $("pass").value);
      $("lock").hidden = true;
      start(data);
    } catch {
      $("lock-error").textContent = "Wrong passphrase.";
      $("lock-error").hidden = false;
    }
  };
}

// ---------- helpers ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "#");
const money = (n) => (n == null ? "?" : "$" + Number(n).toFixed(n % 1 ? 2 : 0));
function ago(iso) {
  const mins = Math.round((Date.now() - new Date(iso)) / 60000);
  if (mins < 60) return mins + " min ago";
  if (mins < 48 * 60) return Math.round(mins / 60) + " h ago";
  return Math.round(mins / 1440) + " days ago";
}
function endingSoon(d) {
  if (!d.expires) return /today|tonight|hours?|ends soon|limited/i.test(d.urgency || "");
  const t = new Date(d.expires) - Date.now();
  return t > 0 && t < 48 * 3600 * 1000;
}

// Tiny line chart as SVG. points = [[label, value], ...]
function sparkline(points, w = 300, h = 34, cls = "spark", target = null) {
  const vals = points.map((p) => p[1]).filter((v) => v != null);
  if (vals.length < 2) return "";
  const lo = Math.min(...vals, target ?? Infinity), hi = Math.max(...vals, target ?? -Infinity);
  const pad = 4, span = hi - lo || 1;
  const x = (i) => pad + (i * (w - 2 * pad)) / (vals.length - 1);
  const y = (v) => h - pad - ((v - lo) / span) * (h - 2 * pad);
  const d = vals.map((v, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1)).join(" ");
  const last = vals.length - 1;
  let extra = `<circle cx="${x(last)}" cy="${y(vals[last])}" r="2.5"/>`;
  if (target != null) extra += `<line x1="0" x2="${w}" y1="${y(target)}" y2="${y(target)}"/><text x="4" y="${y(target) - 3}">target ${money(target)}</text>`;
  return `<svg class="${cls}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><path d="${d}"/>${extra}</svg>`;
}

// ---------- rendering ----------
function start(data) {
  DATA = data;
  $("app").hidden = false;
  renderHeader();
  renderFilters();
  renderDeals();
  renderWatchlist();
  renderFooter();
}

function renderHeader() {
  const run = DATA.run || {};
  const stale = Date.now() - new Date(DATA.generated_at) > 3 * 3600 * 1000;
  const st = stale ? "stale" : run.status || "ok";
  $("status").className = "status " + st;
  $("status").textContent = { ok: "● Running OK", partial: "● Some sources failed", failed: "● Last run failed", stale: "● No update in 3h+" }[st] || st;
  $("updated").textContent = "Updated " + ago(DATA.generated_at) + " · " + new Date(DATA.generated_at).toLocaleString();
  const notes = [];
  if (run.message) notes.push(esc(run.message));
  for (const [name, s] of Object.entries(run.sources || {})) {
    if (s.state === "error") notes.push(`Source <b>${esc(name)}</b> failed: ${esc(s.message)}`);
  }
  if (run.mode && run.mode.includes("dry-run")) notes.push("This was a dry run (no Claude scoring).");
  $("banner").innerHTML = notes.join("<br>");
  $("banner").hidden = !notes.length;
  $("picks").textContent = DATA.top_picks || "Top Picks appear after the first scored run.";
}

function renderFilters() {
  const people = [{ id: "", name: "Everyone" }, ...DATA.people];
  $("people").innerHTML = people.map((p) => `<button data-id="${esc(p.id)}" class="${p.id === state.person ? "on" : ""}">${esc(p.name)}</button>`).join("");
  $("people").onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    state.person = b.dataset.id; renderFilters(); renderDeals();
  };
  const fill = (el, values) => {
    const cur = el.value;
    el.innerHTML = el.options[0].outerHTML + [...new Set(values)].sort().map((v) => `<option>${esc(v)}</option>`).join("");
    el.value = cur;
  };
  fill($("f-cat"), allDeals().map((d) => d.category));
  fill($("f-store"), allDeals().map((d) => d.store));
  for (const id of ["f-cat", "f-store", "f-max", "f-hot", "f-soon", "f-star", "f-hidden", "f-low"]) $(id).oninput = renderDeals;
}

// Visible deals plus (optionally) the ones that scored below the cutoff.
const allDeals = () => DATA.deals.concat(DATA.low_deals || []);

function filtered() {
  const cat = $("f-cat").value, st = $("f-store").value, max = parseFloat($("f-max").value);
  const pool = $("f-low").checked ? allDeals() : DATA.deals;
  return pool.filter((d) =>
    (!state.person || d.for_whom === state.person) &&
    (!cat || d.category === cat) &&
    (!st || d.store === st) &&
    (isNaN(max) || (d.price != null && d.price <= max)) &&
    (!$("f-hot").checked || d.hot) &&
    (!$("f-soon").checked || endingSoon(d)) &&
    (!$("f-star").checked || state.starred.has(d.key)) &&
    ($("f-hidden").checked || !state.hidden.has(d.key)));
}

function card(d) {
  const starred = state.starred.has(d.key), hidden = state.hidden.has(d.key);
  const img = d.image ? `<img src="${esc(safeUrl(d.image))}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'noimg'}))">` : `<div class="noimg"></div>`;
  const flags = d.red_flags.map((f, i) => `<li class="${i === 0 && d.fake_sale ? "fake" : ""}">${esc(f)}</li>`).join("");
  const also = d.also_at && d.also_at.length
    ? `<div class="also">Also at: ${d.also_at.map((a) => `<a href="${esc(safeUrl(a.url))}" target="_blank" rel="noopener noreferrer">${esc(a.store)} ${money(a.price)}</a>`).join(" · ")}</div>` : "";
  const lowest = d.lowest_seen != null && d.history.length > 1 ? ` · lowest seen ${money(d.lowest_seen)}` : "";
  return `<article class="card ${d.hot ? "hot" : ""} ${hidden || d.low_reason ? "dim" : ""}">
    <div class="card-head">${img}<div>
      <p class="title">${esc(d.title)}</p>
      <div class="meta">${esc(d.store)} · ${esc(d.condition || "")} · first seen ${ago(d.first_seen)}</div>
      <div>${d.hot ? '<span class="tag hot">🔥 Hot</span>' : ""}<span class="tag">${esc(d.for_name)}</span><span class="tag">${esc(d.category)}</span><span class="tag">score ${d.overall}</span></div>
    </div></div>
    <div class="price-row"><span class="price">${money(d.price)}</span>
      ${d.was_price ? `<span class="was">${money(d.was_price)}</span>` : ""}
      ${d.pct_off ? `<span class="off">${d.pct_off}% off</span>` : ""}
      <span class="meta">${lowest}</span></div>
    ${sparkline(d.history)}
    ${d.low_reason ? `<div class="low">Below cutoff: ${esc(d.low_reason)}</div>` : ""}
    <p class="why">${esc(d.why)}</p>
    ${flags ? `<ul class="flags">${flags}</ul>` : ""}
    <div class="meta">⏳ ${esc(d.urgency || "no stated deadline")}</div>
    ${also}
    <div class="actions">
      <a href="${esc(safeUrl(d.url))}" target="_blank" rel="noopener noreferrer">View deal</a>
      <button data-act="star" data-key="${esc(d.key)}" aria-label="Star">${starred ? "★" : "☆"}</button>
      <button data-act="hide" data-key="${esc(d.key)}" aria-label="Hide">${hidden ? "Unhide" : "Hide"}</button>
    </div></article>`;
}

// "Starred for Grace: $58 of $100" — adds up the deals you've starred for a person.
function budgetLine() {
  if (!state.person) return "";
  const p = DATA.people.find((x) => x.id === state.person);
  if (!p || p.budget == null) return "";
  const total = allDeals()
    .filter((d) => d.for_whom === state.person && state.starred.has(d.key) && d.price != null)
    .reduce((sum, d) => sum + d.price, 0);
  const over = total > p.budget ? " — over budget!" : "";
  return ` · Starred for ${p.name}: ${money(total)} of ${money(p.budget)}${over}`;
}

function renderDeals() {
  const list = filtered();
  $("count").textContent = `${list.length} deals shown · ${DATA.hidden_count} low-scoring deals ${$("f-low").checked ? "included (greyed out)" : "hidden — tick Show low scores to see them"}` + budgetLine();
  $("deals").innerHTML = list.map(card).join("") || `<p class="muted">No deals match these filters yet.</p>`;
}

$("deals").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-act]"); if (!b) return;
  const set = b.dataset.act === "star" ? state.starred : state.hidden;
  set.has(b.dataset.key) ? set.delete(b.dataset.key) : set.add(b.dataset.key);
  store.set("starred", [...state.starred]); store.set("hidden", [...state.hidden]);
  renderDeals();
});

function renderWatchlist() {
  $("watchlist").innerHTML = (DATA.watchlist || []).map((w) => {
    const rows = (w.latest || []).map((o) => `<tr><td><a href="${esc(safeUrl(o.url))}" target="_blank" rel="noopener noreferrer">${esc(o.store)}</a><div class="meta">${esc(o.title)}</div></td><td><b>${money(o.price)}</b><div class="meta">${esc(o.condition)}</div></td><td class="meta">${esc(o.notes)}</td></tr>`).join("");
    const hit = w.target_price && w.latest && w.latest[0] && w.latest[0].price <= w.target_price;
    return `<div class="watch">
      <b>${esc(w.name)}</b> ${hit ? '<span class="tag hot">At or below target!</span>' : ""}
      <div class="meta">Target ${money(w.target_price)} · lowest ever found ${money(w.lowest_ever)} · ${w.checked_at ? "checked " + ago(w.checked_at) : "not checked yet"}</div>
      ${sparkline(w.series, 300, 90, "chart", w.target_price)}
      ${rows ? `<table>${rows}</table>` : ""}
    </div>`;
  }).join("") || `<p class="muted">No watchlist items.</p>`;
}

function renderFooter() {
  const c = DATA.cost || {}, run = DATA.run || {};
  $("cost").textContent = `Claude API spend: today $${(c.today_usd || 0).toFixed(3)} of $${c.daily_cap_usd} cap · all-time $${(c.total_usd || 0).toFixed(3)} · last run $${(run.cost_usd || 0).toFixed(4)} (${run.input_tokens || 0} in / ${run.output_tokens || 0} out tokens, ${run.web_searches || 0} searches)`;
  $("sources").innerHTML = "<b>Sources (last run)</b><br>" + Object.entries(run.sources || {}).map(([n, s]) => `${esc(n)}: ${esc(s.state)} (${s.count})${s.message ? " — " + esc(s.message) : ""}`).join("<br>");
  $("runs").innerHTML = "<b>Recent runs</b><br>" + (DATA.recent_runs || []).map((r) => `${new Date(r.started_at).toLocaleString()} — ${esc(r.status)} · ${esc(r.mode)} · scored ${r.scored ?? 0} · $${(r.cost_usd || 0).toFixed(4)}`).join("<br>");
  $("lock-btn").onclick = () => { store.del("pass"); location.reload(); };
}

load();
