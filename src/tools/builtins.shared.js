/**
 * HELPERS THE BUILT-IN TOOLS SHARE (builtins.*.js).
 */
const { normalizePhone } = require("../users/phone");

// A spoken name as a LIKE literal: "%" and "_" must not widen the match.
const likeEscape = (s) => String(s).replace(/[\\%_]/g, (c) => `\\${c}`);

/// Parses a model-supplied datetime as the USER's wall-clock time.
/// Models routinely emit bare ISO strings ("2026-09-04T17:00:00"); the old
/// `new Date(s)` read those in the SERVER's zone (UTC in the container),
/// so "5 pm" became 10:30 pm IST. A string carrying its own offset/Z is
/// trusted as-is; a bare one is shifted by ctx.tzOffsetMin.
function parseUserTime(s, tzOffsetMin) {
  if (!s) return null;
  const str = String(s).trim();
  if (!str) return null;
  const hasOffset = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(str);
  const ms = Date.parse(hasOffset ? str : `${str}Z`);
  if (!Number.isFinite(ms)) return null;
  const tz = Number.isFinite(tzOffsetMin) ? tzOffsetMin : 330;
  return hasOffset ? ms : ms - tz * 60_000;
}

/**
 * COORDINATES → A PLACE NAME.
 *
 * Google's geocoder needs GOOGLE_PLACES_API_KEY, and the Places API on
 * this project has been returning 403 since it was disabled — which is
 * why the assistant was heard reading "12.876, 74.844" out loud to a
 * user instead of saying "Kadri, Mangaluru". OpenStreetMap's reverse
 * geocoder needs no key and is enough to name an area, so it backs
 * Google up rather than letting a dead key strand the answer.
 *
 * Nominatim asks for a real User-Agent and no more than one call a
 * second; both are honoured here, and either provider failing just
 * returns null so the caller can say so honestly.
 *
 * @returns {Promise<{address:string, area:string, city:string}|null>}
 */
let lastNominatimAt = 0;
async function reverseGeocode(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const key = process.env.GOOGLE_PLACES_API_KEY;
  if (key) {
    try {
      const r = await fetch(
        `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&key=${key}`,
        { signal: AbortSignal.timeout(6000) }
      );
      const j = await r.json();
      const best = (j.results || [])[0];
      if (best && best.formatted_address) {
        const parts = best.address_components || [];
        const pick = (type) =>
          (parts.find((p) => (p.types || []).includes(type)) || {}).long_name;
        return {
          address: best.formatted_address,
          area: pick("sublocality") || pick("locality") || "",
          city: pick("locality") || pick("administrative_area_level_2") || "",
        };
      }
      if (j.status && j.status !== "ZERO_RESULTS") {
        console.warn("google reverse geocode:", j.status, j.error_message || "");
      }
    } catch (e) {
      console.warn("google reverse geocode failed:", e.message);
    }
  }

  try {
    const wait = 1100 - (Date.now() - lastNominatimAt);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastNominatimAt = Date.now();
    const r = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&lat=${lat}&lon=${lng}`,
      {
        signal: AbortSignal.timeout(6000),
        headers: {
          "User-Agent": "MyAssistant/1.0 (+https://myassistantapp.tech)",
          "Accept-Language": "en",
        },
      }
    );
    if (!r.ok) throw new Error(`nominatim ${r.status}`);
    const j = await r.json();
    const a = j.address || {};
    const city = a.city || a.town || a.village || a.county || a.state_district || "";
    const area =
      a.suburb || a.neighbourhood || a.city_district || a.village || a.town || city;
    if (!j.display_name && !area) return null;
    return { address: j.display_name || area, area, city };
  } catch (e) {
    console.warn("osm reverse geocode failed:", e.message);
  }
  return null;
}

/**
 * A SEARCH RESULT TITLE → THE NAME OF AN ACTUAL PLACE, OR NOTHING.
 *
 * "best restaurants near me" returns directory pages far more often than
 * restaurants: measured on his own coordinates, the top three were "Best
 * Restaurants in Mallikatte, Mangalore - magicpin | April, 2026",
 * "Mallikatte Restaurants, Mangalore" and a Justdial roundup. Reading
 * those out is worse than saying nothing — the user hears three
 * confident recommendations, none of which is a restaurant.
 *
 * So a title is trimmed to the part before the site's own furniture
 * ("… | Zomato", "… - Justdial") and before the address that usually
 * follows a comma, and anything still shaped like a LISTING rather than
 * a PLACE is dropped entirely. "Green Chilli, Mallikatte, Mangalore |
 * Zomato" becomes "Green Chilli"; the magicpin roundup becomes nothing.
 *
 * @returns {string} the place name, or "" when the title is not one
 */
const LISTING_RX = new RegExp(
  [
    "^(the\\s+)?(best|top|good|cheap|famous|popular|\\d+)\\b",
    "\\b(restaurants?|hotels?|cafes?|caf\u00e9s?|places|shops?|stores?|" +
      "clinics?|hospitals?|doctors?|salons?|gyms?|bars?|pubs?)\\s+" +
      "(in|near|around|at)\\b",
    "^(list|guide|explore|discover|find|search)\\b",
    "\\b(near me|nearby|open now|delivery|menu, reviews)\\b",
    // "Mallikatte Restaurants" is a directory page for an area, not a
    // restaurant — a real one is almost never named in the plural.
    "\\b(restaurants|hotels|cafes|caf\u00e9s|places|shops|stores|clinics|" +
      "hospitals|doctors|salons|gyms|bars|pubs|dentists|pharmacies|" +
      "chemists|listings)\\s*$",
  ].join("|"),
  "i"
);
const SITE_ONLY_RX =
  /^(justdial|zomato|swiggy|tripadvisor|magicpin|yelp|google maps|dineout|eazydiner|practo|facebook|instagram|youtube)$/i;

/**
 * Pages that are never a place, however place-like the title reads.
 * "petrol pump" near Mangalore returned "image 117 of 215 photos on
 * Flickr" as its best result — a photograph of one, which the model
 * would have recommended as somewhere to buy fuel.
 */
const NOT_A_PLACE_HOST_RX =
  /(^|\.)(flickr|pinterest|wikipedia|wikimedia|youtube|youtu|facebook|instagram|twitter|x|reddit|quora|linkedin|amazon|flipkart|alamy|shutterstock|istockphoto|gettyimages|dreamstime|123rf|indiamart|olx|tumblr|medium)\./i;
const NOT_A_PLACE_WORD_RX =
  /\b(photos?|image|images|stock|wallpapers?|wikipedia|videos?|meaning|definition|download|pdf)\b/i;

// A title that is just a domain, and the placeholder titles a search
// backend uses when it has no title at all.
const BARE_DOMAIN_RX = /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+\.?$/i;
const GENERIC_TITLE_RX =
  /^(web answer|answer|source|sources|result|results|untitled|link|home|homepage|search)$/i;

function placeName(title, url) {
  let t = String(title || "").trim();
  if (!t) return "";
  // A RESULT WE CANNOT TRACE TO A SITE IS NOT A PLACE.
  //
  // Every host check below hung off `if (url)`, so a result with no URL
  // skipped the lot. The grounding fallback returns exactly that — a
  // lead row titled "Web answer" with an empty url, and sources titled
  // "source" — and both sailed through to be read out as restaurants by
  // the tool built to stop invented place lists. No usable link, no name.
  let host = "";
  try {
    const u = new URL(String(url || ""));
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    host = u.hostname;
  } catch (_) {
    return "";
  }
  // "justdial.com" defeated the site list by one character, because that
  // list is anchored on the bare name. A domain is never a place name.
  if (BARE_DOMAIN_RX.test(t)) return "";
  if (GENERIC_TITLE_RX.test(t)) return "";
  let brand = "";
  {
    try {
      if (NOT_A_PLACE_HOST_RX.test(host)) return "";
      // The site's OWN name, whatever it is: naukri.com titled a result
      // "Naukri" and mappls.com titled one "Mappls", and both came back
      // as chemists near him. A hand-kept list of sites will always be
      // one site behind, so the brand is taken from the domain itself.
      brand = host.replace(/^www\./i, "").split(".")[0].replace(/[^a-z0-9]/gi, "").toLowerCase();
    } catch (_) {/* a host we cannot read is judged on its title alone */}
  }
  // The site's own furniture, always after a pipe or a spaced dash.
  t = t.split(/\s+[|\u2013\u2014]\s+|\s+-\s+/)[0].trim();
  // "Green Chilli, Mallikatte, Mangalore" — the address starts at the comma.
  t = t.split(",")[0].trim();
  t = t.replace(/\s*[\(\[].*$/, "").trim();
  if (t.length < 3 || t.length > 40) return "";
  if (SITE_ONLY_RX.test(t)) return "";
  if (brand && brand.length > 2 &&
      t.replace(/[^a-z0-9]/gi, "").toLowerCase() === brand) return "";
  if (LISTING_RX.test(t)) return "";
  if (NOT_A_PLACE_WORD_RX.test(t)) return "";
  // A name with no letters (a phone number, a date) is not a place.
  if (!/[a-z\u0900-\u0DFF]/i.test(t)) return "";
  return t;
}

/**
 * VIDEO NOTES (2026-09-26). The recorder screen — and the app's
 * open_app_screen case for it — arrive in build 118; a script is one
 * breath of speech, which is all the owner's Colab clip is made for.
 */
const VIDEO_NOTE_MIN_BUILD = 118;
const VIDEO_NOTE_MAX_WORDS = 60;

/**
 * WHO IS "X"? The recipient resolution send_agent_message has always
 * used, lifted out on 2026-09-26 so send_video_note resolves a spoken
 * name to exactly the person a text message would have reached.
 *
 * @returns {{ambiguous: string}}  more than one registered user matches
 *   | {{contactPhone: null}}      nobody found
 *   | {{contactPhone, toPhone, appUser, name}} — appUser {id, fcm_token}
 *     is null when the number has no verified app account behind it.
 */
async function resolveRecipient(userId, spokenName) {
  const { one } = require("../db");
  // "Inform Hemalatha's agent" names the PERSON, not a contact called
  // "Hemalatha's agent" — strip the agent suffix before resolving.
  const contactLower = String(spokenName)
    .toLowerCase()
    .replace(/['’]?s?\s+(agent|assistant)\s*$/i, "")
    .trim();

  // 1. Resolve the name to a number — through the SHARED resolver,
  // which ranks exact > whole-name nickname ("Ammmmaaa" for amma) >
  // prefix > substring. The old inline LIKE query here picked the
  // SHORTEST substring hit, which sent "message amma" to "Dammayathi".
  const { resolveContact } = require("../users/resolve");
  const { query } = require("../db");
  const { match, candidates } = await resolveContact(
    userId,
    contactLower
  );

  let contactPhone = match?.phone || null;
  if (!contactPhone && candidates.length) {
    // Ambiguous by name — but THIS tool can only deliver to registered
    // app users. If exactly one candidate is registered, they are the
    // only possible recipient; more than one means genuinely ask.
    const phones = candidates
      .map((c) => normalizePhone(c.phone))
      .filter(Boolean);
    const regd = await query(
      `SELECT phone_number FROM users
        WHERE phone_number = ANY($1) AND phone_verified_at IS NOT NULL`,
      [phones]
    ).catch(() => []);
    if (regd.length === 1) contactPhone = regd[0].phone_number;
    else if (regd.length > 1) {
      return { ambiguous: candidates.map((c) => c.name).slice(0, 4).join(", ") };
    }
  }
  if (!contactPhone) {
    // Not in the address book — but the recipient may simply BE a
    // registered user whose name the user spoke ("Hemalatha"), saved
    // in contacts under something else entirely ("Ammmmaaa"). A single
    // unambiguous verified-user name match is safe to deliver to.
    const users = await query(
      `SELECT phone_number FROM users
        WHERE phone_verified_at IS NOT NULL AND phone_number IS NOT NULL
          AND (lower(name) = $1 OR lower(name) LIKE $2 || ' %' ESCAPE '\\')`,
      [contactLower, likeEscape(contactLower)]
    ).catch(() => []);
    if (users.length === 1) contactPhone = users[0].phone_number;
  }
  if (!contactPhone) return { contactPhone: null };

  // 2. Check if that phone number belongs to a registered user of the app.
  //
  // Normalise first. This is an exact-string match, and the same person
  // is "+91 98765 43210" in one address book and "9876543210" in
  // another. Comparing raw text made real registered users look absent,
  // and the failure was silent — the assistant simply said they were
  // not on the app. Both sides go through E.164 so they meet.
  //
  // Only a VERIFIED number counts: phone_verified_at NULL means nobody
  // proved they own it, so delivering there could hand this message to
  // whoever typed it.
  const toPhone = normalizePhone(contactPhone);
  const appUser = toPhone
    ? await one(
        `SELECT id, fcm_token FROM users
          WHERE phone_number = $1 AND phone_verified_at IS NOT NULL
          LIMIT 1`,
        [toPhone]
      )
    : null;
  return { contactPhone, toPhone, appUser, name: match?.name || null };
}

/**
 * THE ADDRESS CARD (2026-09-30) — remember_address and show_address put
 * the address on screen: {type:'show_address', name, label, address,
 * phone?, saved}. phone is the person's number when it is on file, so the
 * card can call them; absent otherwise, never empty.
 */
function addressCard(person, label, address, saved) {
  const card = { type: "show_address", name: person.name, label, address, saved: !!saved };
  const phone = String(person.phone || "").trim();
  if (phone) card.phone = phone;
  return card;
}

/** A PIN code said digit by digit — "560011" read as a number is noise. */
function speakablePin(address) {
  return String(address).replace(/[.\s]+$/, "")
    .replace(/\b([1-9]\d{2})\s?(\d{3})\b/g, (_m, a, b) => `${a}${b}`.split("").join(" "));
}

/** "Ravi's home address is …" — read out, with what else is on file. */
function addressSpeech(r) {
  const addr = speakablePin(r.address);
  const lead = r.label === "saved note"
    ? `Here's what I have for ${r.person.name}'s address: ${addr}.`
    : r.asked
      ? `I don't have ${r.person.name}'s ${r.asked} address — the ${r.label} address is ${addr}.`
      : `${r.person.name}'s ${r.label} address is ${addr}.`;
  const also = r.others.map((o) => o.label);
  return also.length ? `${lead} I also have the ${also.join(" and ")} address.` : lead;
}

/** "in 2 hours", "tomorrow", "on Friday" — spoken, not ISO. */
function relative(ms, now) {
  const d = Math.round((ms - now) / 60000);
  if (d < 60) return `in ${Math.max(1, d)} minutes`;
  if (d < 24 * 60) return `in ${Math.round(d / 60)} hours`;
  const days = Math.round(d / (60 * 24));
  if (days === 1) return "tomorrow";
  if (days < 7) return `in ${days} days`;
  return `in ${Math.round(days / 7)} weeks`;
}

module.exports = {
  likeEscape, parseUserTime, reverseGeocode, placeName, VIDEO_NOTE_MIN_BUILD,
  VIDEO_NOTE_MAX_WORDS, resolveRecipient, addressCard, addressSpeech, relative,
};
