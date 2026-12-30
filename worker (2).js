// Bepul ochiq xizmatlar. Biri ishlamasa, keyingisi sinaladi.
const PROXIES = ["instagramfix.com", "kkinstagram.com", "vxinstagram.com", "ddinstagram.com"];
const UA = "TelegramBot (like TwitterBot)";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Bir marta ochiladi: /setup?key=WEBHOOK_SECRET
    if (url.pathname === "/setup") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) return new Response("Ruxsat yo'q", { status: 403 });
      const r = await tg(env, "setWebhook", { url: url.origin, secret_token: env.WEBHOOK_SECRET });
      return Response.json(r);
    }

    if (request.method !== "POST") return new Response("Bot ishlayapti");
    if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET)
      return new Response("Ruxsat yo'q", { status: 403 });

    const update = await request.json();
    ctx.waitUntil(handle(update.message, env));
    return new Response("ok");
  },
};

async function handle(msg, env) {
  if (!msg?.text) return;
  const chat_id = msg.chat.id;

  if (msg.text.startsWith("/start"))
    return tg(env, "sendMessage", { chat_id, text: "Instagram video yoki post havolasini yuboring." });

  const link = msg.text.match(/https?:\/\/\S*instagram\.com\/\S+/i)?.[0];
  if (!link) return tg(env, "sendMessage", { chat_id, text: "Instagram havolasini yuboring." });

  const path = await resolvePath(link);
  if (!path) return tg(env, "sendMessage", { chat_id, text: "Havolani ochib bo'lmadi. Uni brauzerda oching va manzil qatoridagi /reel/ yoki /p/ li havolani yuboring." });

  for (const host of PROXIES) {
    try {
      const media = await findMedia(`https://${host}${path}`);
      if (!media) continue;
      const method = media.type === "video" ? "sendVideo" : "sendPhoto";
      const res = await tg(env, method, { chat_id, [media.type]: media.url });
      if (res.ok) return;
    } catch (e) {
      console.log(host, e.message);
    }
  }

  // Fayl yuborilmasa (masalan, juda katta), ko'rish havolasi beriladi
  return tg(env, "sendMessage", {
    chat_id,
    text: `Faylni yuborib bo'lmadi. Shu havolani sinab ko'ring:\nhttps://${PROXIES[0]}${path}`,
  });
}

// /share/ havolalarini haqiqiy post manziliga aylantiradi
async function resolvePath(link) {
  if (/\/share\//i.test(link)) link = await unshare(link);
  const m = link?.match(/instagram\.com\/(?:[A-Za-z0-9_.]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
  if (!m) return null;
  const kind = m[1].toLowerCase() === "reels" ? "reel" : m[1].toLowerCase();
  return `/${kind}/${m[2]}/`;
}

async function unshare(link) {
  const agents = [
    "curl/8.5.0",
    "facebookexternalhit/1.1",
    UA,
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36",
  ];
  const found = /instagram\.com\/(?:[A-Za-z0-9_.]+\/)?(?:p|reel|reels|tv)\/[A-Za-z0-9_-]+/i;

  for (const agent of agents) {
    let current = link;
    for (let i = 0; i < 4; i++) {
      const r = await fetch(current, { headers: { "User-Agent": agent }, redirect: "manual" });
      const location = r.headers.get("Location");
      console.log("share", agent.slice(0, 12), r.status, location);
      if (location) {
        current = new URL(location, current).href;
        const next = new URL(current).searchParams.get("next");
        if (next) current = new URL(next, "https://www.instagram.com").href;
        if (found.test(current)) return current;
        if (current.includes("/accounts/login")) break;
        continue;
      }
      const html = (await r.text()).replace(/\\\//g, "/");
      const hit = html.match(found);
      if (hit) return "https://www." + hit[0];
      break;
    }
  }
  return null;
}

async function findMedia(pageUrl) {
  const r = await fetch(pageUrl, { headers: { "User-Agent": UA }, redirect: "manual" });
  const location = r.headers.get("Location");
  if (location) {
    if (!/cdninstagram|fbcdn/.test(location)) return null;
    return { type: /\.mp4/.test(location) ? "video" : "photo", url: location };
  }
  if (!r.ok) return null;

  const html = await r.text();
  const meta = (name) => {
    const tags = html.match(/<meta[^>]+>/gi) || [];
    const tag = tags.find((t) => new RegExp(`(property|name)=["']${name}["']`, "i").test(t));
    const value = tag?.match(/content=["']([^"']+)["']/i)?.[1];
    return value ? new URL(value.replace(/&amp;/g, "&"), pageUrl).href : null;
  };

  const video = meta("og:video") || meta("og:video:secure_url") || meta("twitter:player:stream");
  if (video) return { type: "video", url: video };

  // Reel uchun faqat muqova rasmini yubormaymiz
  if (/\/(reel|tv)\//.test(pageUrl)) return null;
  const image = meta("og:image") || meta("twitter:image");
  return image ? { type: "photo", url: image } : null;
}

async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return r.json();
}
