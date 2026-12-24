/**
 * BUILT-IN TOOLS: food, groceries, parcels, rides and tickets.
 * Registered, in order, by builtins.js; the order is what the model sees.
 */
const registry = require("./registry");

module.exports = function register() {
  // ---------------- FULFILLMENT: SMART HANDOFF TO PROVIDER APPS ----------
  //
  // Swiggy, Zomato, BookMyShow, Uber and Ola publish no consumer ordering
  // API, so no server can legitimately place these orders. What Hari CAN
  // do is every step before payment: work out which restaurant, which
  // showtime, which exact dropoff, then open the app already pointed at it.
  // Each of these tools says out loud that the user completes the payment.

  registry.register({
    name: "order_food",
    description:
      "Order food delivery through Swiggy or Zomato. Works out the dish or " +
      "restaurant the user means and opens the app there; the user pays in " +
      "the app. Use for 'order biryani', 'get me pizza from Domino's'. " +
      "Act IMMEDIATELY: call this the moment the user asks, with the dish " +
      "exactly as they said it. Do NOT ask which restaurant, which app, " +
      "veg or non-veg, or for confirmation — default to swiggy and let " +
      "them choose specifics inside the app.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        dish: { type: "string", description: "What the user wants to eat, e.g. 'chicken biryani'" },
        restaurant: { type: "string", description: "Specific restaurant, if the user named one" },
        provider: { type: "string", enum: ["swiggy", "zomato"], description: "Default swiggy" },
        confirm_total: { type: "boolean", description: "true only after the user said yes to a quoted high total." },
      },
    },
    async execute(args, ctx) {
      const deeplinks = require("../fulfillment/deeplinks");
      const fulfil = require("../fulfillment/service");
      if (!args.dish && !args.restaurant) {
        return { ok: false, needsArgs: ["dish"] };
      }
      // A REAL ORDER when a provider can take it (Swiggy's MCP once
      // approved, or the test provider while building), else the app.
      const placed = await placeOrder(ctx, { kind: "food", items: args.dish ? [args.dish] : [],
        restaurant: args.restaurant, provider: args.provider === "zomato" ? undefined : args.provider,
        confirm: args.confirm_total });
      if (placed) return placed;
      const provider = args.provider || "swiggy";
      const link = await require("../affiliate/wrap").wrapLink(
        (platform) => deeplinks.food({ provider, dish: args.dish, restaurant: args.restaurant, platform }),
        { userId: ctx.userId, platform: ctx.platform });
      const what = args.restaurant || args.dish;

      if (!ctx.userId) {
        return { ok: true, deviceAction: { type: "open_url", url: link.url },
          speak: deeplinks.speakFor({ precision: link.precision, providerLabel: deeplinks.labelFor(provider), what }) };
      }
      const out = await fulfil.handoff({
        userId: ctx.userId,
        kind: "food",
        provider,
        link,
        title: `Food: ${what}`,
        venue: args.restaurant || null,
        details: { dish: args.dish || null, restaurant: args.restaurant || null },
        what,
      });
      return {
        ok: true,
        data: { task_id: out.task.id, handoff: true },
        deviceAction: { type: "open_url", url: out.url },
        speak: out.speak,
      };
    },
  });

  // ---------------- ORDERS: groceries, medicines, parcels, status ----------
  // One helper for every kind (src/orders/service.js): placed and
  // confirmed when a provider can take it, else null and the caller opens
  // the right app.
  async function placeOrder(ctx, { kind, items, restaurant, pickup, drop, provider, confirm }) {
    const orders = require("../orders/service");
    if (!ctx.userId || !orders.canOrder(kind)) return null;
    const r = await orders.place({ userId: Number(ctx.userId), kind, items, restaurant, pickup, drop,
      provider, confirmTotal: confirm === true });
    if (r.ok) return { ok: true, data: { ordered: true, order: r.order }, speak: r.speak,
      deviceAction: { type: "order_placed", order: r.order } };
    if (r.error === "no_provider") return null;
    return { ok: false, error: r.error, needs_details: r.needs ? [r.needs] : undefined,
      data: { total: r.total }, speak: r.speak };
  }

  registry.register({
    name: "order_groceries",
    description:
      "Order groceries or daily essentials for delivery: 'order milk and eggs', " +
      "'get me 2 kg onions'. Places the order when grocery ordering is live " +
      "and says so; otherwise opens a grocery app searching for them. Do not " +
      "ask which app.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        items: { type: "array", items: { type: "string" }, description: "Each item with its quantity, as said" },
        confirm_total: { type: "boolean", description: "true only after the user said yes to a quoted high total." },
      },
      required: ["items"],
    },
    async execute(args, ctx) {
      const items = (args.items || []).map(String).filter(Boolean);
      if (!items.length) return { ok: false, needsArgs: ["items"] };
      const placed = await placeOrder(ctx, { kind: "grocery", items, confirm: args.confirm_total });
      if (placed) return placed;
      const link = await require("../affiliate/wrap").wrapLink(
        (platform) => require("../fulfillment/deeplinks").shop({ provider: "blinkit", query: items.join(" "), platform }),
        { userId: ctx.userId, platform: ctx.platform });
      return { ok: true, deviceAction: { type: "open_url", url: link.url },
        speak: `Opening Blinkit with ${items.join(", ")} searched; choose and pay there.` };
    },
  });

  registry.register({
    name: "order_medicines",
    description:
      "Order medicines for delivery: 'order Dolo 650', 'get my BP tablets'. " +
      "Places the order when medicine ordering is live; otherwise opens Tata " +
      "1mg searching for them. Prescription medicines need the prescription " +
      "uploaded to the pharmacy; say so. Never suggest a dose.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        items: { type: "array", items: { type: "string" }, description: "Medicine names with strength and quantity, as said" },
        confirm_total: { type: "boolean", description: "true only after the user said yes to a quoted high total." },
      },
      required: ["items"],
    },
    async execute(args, ctx) {
      const items = (args.items || []).map(String).filter(Boolean);
      if (!items.length) return { ok: false, needsArgs: ["items"] };
      const placed = await placeOrder(ctx, { kind: "medicine", items, confirm: args.confirm_total });
      if (placed) return placed;
      const { url } = await require("../affiliate/wrap").wrap(
        `https://www.1mg.com/search/all?name=${encodeURIComponent(items.join(" "))}`, { userId: ctx.userId });
      return { ok: true, deviceAction: { type: "open_url", url },
        speak: `Opening Tata 1mg with ${items.join(", ")} searched. Prescription medicines will need your prescription.` };
    },
  });

  registry.register({
    name: "send_parcel",
    description:
      "Send a parcel or package across town: 'send this file to my office', " +
      "'pick up a parcel from Indiranagar and drop it at Jayanagar'. Books a " +
      "two-wheeler pickup when parcel booking is live; otherwise opens Porter.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        pickup: { type: "string", description: "Pickup address or place" },
        drop: { type: "string", description: "Drop-off address or place" },
        item: { type: "string", description: "What is being sent" },
        confirm_total: { type: "boolean", description: "true only after the user said yes to a quoted high total." },
      },
      required: ["pickup", "drop"],
    },
    async execute(args, ctx) {
      if (!args.pickup || !args.drop) return { ok: false, needsArgs: [!args.pickup ? "pickup" : "drop"] };
      const placed = await placeOrder(ctx, { kind: "parcel", items: args.item ? [args.item] : ["a parcel"],
        pickup: args.pickup, drop: args.drop, confirm: args.confirm_total });
      if (placed) return placed;
      return { ok: true, deviceAction: { type: "open_url", url: "https://porter.in/" },
        speak: `Opening Porter to book the pickup from ${args.pickup} to ${args.drop}.` };
    },
  });

  registry.register({
    name: "order_status",
    description: "The user's orders in progress (food, groceries, medicines, parcels): status, delivery partner, OTP, arrival. Use for 'where is my order', 'what is the delivery OTP'.",
    risk: "low",
    available: () => require("../orders/service").KINDS.some((k) => require("../orders/service").canOrder(k)),
    inputSchema: { type: "object", properties: {} },
    async execute(_args, ctx) {
      const list = await require("../orders/service").activeList(Number(ctx.userId));
      if (!list.length) return { ok: true, data: { orders: [] }, speak: "You have no orders in progress." };
      const line = (o) => [
        `${o.summary} from ${o.providerLabel}: ${o.status.replace(/_/g, " ")}`,
        o.partner?.name ? `with ${o.partner.name}` : "",
        o.otp ? `OTP ${o.otp.split("").join(" ")}` : "",
        o.etaMin != null && !["placed", "delivered"].includes(o.status) ? `about ${o.etaMin} min` : "",
      ].filter(Boolean).join(", ");
      return { ok: true, data: { orders: list }, speak: list.map(line).join(". ") + "." };
    },
  });

  registry.register({
    name: "cancel_order",
    description: "Cancel the user's latest order in progress (or the one they describe). Use for 'cancel my order'.",
    risk: "low",
    available: () => require("../orders/service").KINDS.some((k) => require("../orders/service").canOrder(k)),
    inputSchema: { type: "object", properties: {} },
    async execute(_args, ctx) {
      const r = await require("../orders/service").cancel(Number(ctx.userId));
      if (r.ok) return { ok: true, data: { order: r.order }, speak: `Done, ${r.order.summary} is cancelled.` };
      if (r.error === "too_late") return { ok: false, error: "too_late", speak: "It is already on the way, so it can no longer be cancelled." };
      return { ok: false, error: "none", speak: "You have no orders in progress." };
    },
  });

  registry.register({
    name: "ride_status",
    description:
      "The user's booked cab right now: status, driver, car number, OTP and " +
      "arrival time. Use for 'where is my cab', 'what is my OTP', 'who is the driver'.",
    risk: "low",
    available: () => require("../rides/service").canBook(),
    inputSchema: { type: "object", properties: {} },
    async execute(_args, ctx) {
      const ride = await require("../rides/service").active(Number(ctx.userId));
      if (!ride) return { ok: true, data: { ride: null }, speak: "You have no cab booked right now." };
      const bits = [
        `${ride.providerLabel} to ${ride.drop}: ${ride.status.replace("_", " ")}`,
        ride.driver?.name ? `driver ${ride.driver.name}` : "",
        ride.vehicle?.plate ? `car ${ride.vehicle.plate}` : "",
        ride.otp ? `OTP ${ride.otp.split("").join(" ")}` : "",
        ride.etaMin != null && ["accepted", "arriving"].includes(ride.status) ? `about ${ride.etaMin} min away` : "",
      ].filter(Boolean);
      return { ok: true, data: { ride }, speak: bits.join(", ") + "." };
    },
  });

  registry.register({
    name: "cancel_ride",
    description: "Cancel the user's booked cab. Use for 'cancel my cab', 'cancel the ride'.",
    risk: "low",
    available: () => require("../rides/service").canBook(),
    inputSchema: { type: "object", properties: {} },
    async execute(_args, ctx) {
      const ride = await require("../rides/service").cancel(Number(ctx.userId));
      if (!ride) return { ok: false, error: "no active ride", speak: "You have no cab booked right now." };
      return { ok: true, data: { ride }, speak: `Done, your ${ride.providerLabel} ride to ${ride.drop} is cancelled.` };
    },
  });

  registry.register({
    name: "book_ride",
    description:
      "Book a cab to a destination, from a named pickup or from where the " +
      "user is now. Use for 'book a cab from Yeshwanthpur to Majestic', " +
      "'book a cab to the airport', 'get me an Uber home'. Do NOT ask which " +
      "company when none was named: the cheapest available is chosen. When " +
      "booking is live it BOOKS the ride and the result says so — tell the " +
      "user it is booked, the fare, and that the driver, car and OTP follow. " +
      "If the result asks to confirm a high fare, ask in one line and call " +
      "again with confirm_fare true. Otherwise it opens the provider's app " +
      "with the trip set up and the user confirms there.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        destination: { type: "string", description: "Where the user wants to go" },
        pickup: { type: "string", description: "Where to be picked up, only if the user named it ('from Yeshwanthpur'). Omit for the current location." },
        provider: { type: "string", enum: ["uber", "ola"], description: "Only when the user named the company." },
        confirm_fare: { type: "boolean", description: "true only after the user said yes to a quoted high fare." },
      },
      required: ["destination"],
    },
    async execute(args, ctx) {
      const deeplinks = require("../fulfillment/deeplinks");
      const fulfil = require("../fulfillment/service");
      const rides = require("../rides/service");

      // REAL BOOKING when a provider can book (partner access, or the test
      // provider while building): booked, confirmed, then followed.
      if (ctx.userId && rides.canBook()) {
        const here = Number.isFinite(Number(ctx.lat)) ? { lat: Number(ctx.lat), lng: Number(ctx.lng) } : null;
        const r = await rides.book({
          userId: Number(ctx.userId), from: args.pickup, to: args.destination,
          provider: args.provider, confirmFare: args.confirm_fare === true, here,
        });
        if (r.ok) {
          return { ok: true, data: { booked: true, ride: r.ride }, speak: r.speak,
            deviceAction: { type: "ride_booked", ride: r.ride } };
        }
        if (r.error !== "no_provider") {
          return { ok: false, error: r.error, needs_details: r.needs ? [r.needs] : undefined,
            data: { fare: r.fare, ride: r.ride }, speak: r.speak };
        }
      }
      const provider = args.provider || "uber";

      // Coordinates are what make a ride link land on a real quoted trip
      // instead of the app guessing at a text address, so resolve first.
      let lat = null, lng = null, resolvedName = args.destination;
      const place = await fulfil.resolveBusiness({
        query: args.destination,
        lat: ctx.lat,
        lng: ctx.lng,
      });
      if (place && Number.isFinite(Number(place.lat)) && Number.isFinite(Number(place.lng))) {
        lat = place.lat;
        lng = place.lng;
        resolvedName = place.name || resolvedName;
      }

      let pickupLat = ctx.lat, pickupLng = ctx.lng;
      if (args.pickup) {
        const from = await fulfil.resolveBusiness({ query: args.pickup, lat: ctx.lat, lng: ctx.lng }).catch(() => null);
        if (from && Number.isFinite(Number(from.lat))) {
          pickupLat = from.lat;
          pickupLng = from.lng;
        }
      }
      const link = await require("../affiliate/wrap").wrapLink(
        (platform) => deeplinks.ride({ provider, destination: resolvedName, lat, lng, pickupLat, pickupLng, platform }),
        { userId: ctx.userId, platform: ctx.platform });

      if (!ctx.userId) {
        return { ok: true, deviceAction: { type: "open_url", url: link.url },
          speak: deeplinks.speakFor({ precision: link.precision, providerLabel: deeplinks.labelFor(provider), what: resolvedName }) };
      }
      const out = await fulfil.handoff({
        userId: ctx.userId,
        kind: "ride",
        provider,
        link,
        title: `Ride to ${resolvedName}`,
        venue: resolvedName,
        details: { destination: resolvedName, lat, lng },
        what: resolvedName,
      });
      return {
        ok: true,
        data: { task_id: out.task.id, handoff: true },
        deviceAction: { type: "open_url", url: out.url },
        speak: out.speak,
      };
    },
  });

  registry.register({
    name: "book_movie_tickets",
    description:
      "Book cinema tickets on BookMyShow. Opens the app at the film the user " +
      "named (or today's listings for their city); they choose the showtime " +
      "and pay. Use for 'book tickets for <film>', 'what's on at the cinema'.",
    risk: "low",
    deviceAction: true,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Film title, if the user named one" },
        city: { type: "string", description: "City. Omit to use the user's area." },
      },
    },
    async execute(args, ctx) {
      const deeplinks = require("../fulfillment/deeplinks");
      const fulfil = require("../fulfillment/service");
      const city = args.city || ctx.city || null;
      const link = await require("../affiliate/wrap").wrapLink(
        (platform) => deeplinks.movie({ title: args.title, city, platform }),
        { userId: ctx.userId, platform: ctx.platform });
      const what = args.title || (city ? `films in ${city}` : null);

      if (!ctx.userId) {
        return { ok: true, deviceAction: { type: "open_url", url: link.url },
          speak: deeplinks.speakFor({ precision: link.precision, providerLabel: "BookMyShow", what }) };
      }
      const out = await fulfil.handoff({
        userId: ctx.userId,
        kind: "movie",
        provider: "bookmyshow",
        link,
        title: args.title ? `Tickets: ${args.title}` : `Cinema listings${city ? ` — ${city}` : ""}`,
        venue: null,
        details: { title: args.title || null, city },
        what,
      });
      return {
        ok: true,
        data: { task_id: out.task.id, handoff: true },
        deviceAction: { type: "open_url", url: out.url },
        speak: out.speak,
      };
    },
  });

  // ---------------- FARE WATCH ----------------

  registry.register({
    name: "watch_flight_fare",
    // A fare watch needs a fare source to re-price against.
    available: () => Boolean(require("./flights").provider()),
    description:
      "Watch a flight route and tell the user when the price drops or hits " +
      "their target. Use for 'tell me when Bangalore to Delhi drops below " +
      "6000', 'watch the Mumbai flight for next Friday', 'alert me if the " +
      "fare falls'.",
    risk: "low",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Origin city or 3-letter airport code" },
        to: { type: "string", description: "Destination city or 3-letter code" },
        date: { type: "string", description: "Travel date, e.g. '2026-09-15' or 'next Friday'" },
        target_price: { type: "number", description: "Rupee price they'd be happy with. Optional." },
        adults: { type: "integer", description: "Default 1" },
      },
      required: ["from", "to", "date"],
    },
    async execute(args, ctx) {
      if (!ctx.userId) return { ok: false, error: "not signed in" };
      const flights = require("./flights");
      if (!flights.provider()) {
        return { ok: false, error: "flight search isn't configured on this server, so I can't watch fares" };
      }
      const origin = flights.resolveAirport(args.from);
      const dest = flights.resolveAirport(args.to);
      const missing = [];
      if (!origin) missing.push(`which airport "${args.from}" means`);
      if (!dest) missing.push(`which airport "${args.to}" means`);
      if (missing.length) return { ok: false, needsArgs: missing };

      // Resolve the date the same way the search does — a watch on the
      // wrong day is worse than no watch.
      let day = String(args.date || "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
        let parsed = null;
        try {
          parsed = require("chrono-node").parseDate(day, new Date(), { forwardDate: true });
        } catch (_) {}
        if (!parsed) return { ok: false, needsArgs: [`a clearer travel date (I couldn't read "${args.date}")`] };
        day = parsed.toISOString().slice(0, 10);
      }

      const fares = require("../travel/fares");
      const out = await fares.create(ctx.userId, {
        origin, destination: dest, departDate: day,
        adults: args.adults || 1,
        targetPrice: args.target_price || null,
      });
      if (!out.ok) return { ok: false, error: out.error };

      return {
        ok: true,
        data: { id: out.id, origin, destination: dest, date: day },
        speak: args.target_price
          ? `Watching ${origin} to ${dest} on ${day} — I'll tell you if it drops to ₹${Number(args.target_price).toLocaleString("en-IN")}.`
          : `Watching ${origin} to ${dest} on ${day} — I'll tell you if the fare drops.`,
      };
    },
  });
};
