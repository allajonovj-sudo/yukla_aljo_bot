// Bepul ochiq xizmatlar. Biri ishlamasa, keyingisi sinaladi.
const PROXIES = ["instagramfix.com", "kkinstagram.com", "vxinstagram.com", "ddinstagram.com"];
const CAPTION = "🔥 @yukla_aljo_bot orqali Instagram videolarini tez yuklab oling!";
const FILE_BUTTON = { text: "📁 Fayl qilib yuklab olish", callback_data: "file" };
const textButton = (path) => ({ text: "📝 Post matni", callback_data: `t:${path}` });
const buttons = (path) => ({ inline_keyboard: [[FILE_BUTTON], [textButton(path)]] });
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
    ctx.waitUntil(update.callback_query ? onButton(update.callback_query, env) : handle(update.message, env));
    return new Response("ok");
  },
};

async function handle(msg, env) {
  if (!msg?.text) return;
  const chat_id = msg.chat.id;

  if (msg.text === "/id") return tg(env, "sendMessage", { chat_id, text: String(chat_id) });
  // OWNER_ID qo'shilsa, bot faqat egasiga javob beradi
  if (env.OWNER_ID && String(chat_id) !== env.OWNER_ID) return;

  if (msg.text.startsWith("/start"))
    return tg(env, "sendMessage", { chat_id, text: "Instagram video yoki post havolasini yuboring." });

  const link = msg.text.match(/https?:\/\/\S*instagram\.com\/\S+/i)?.[0];
  if (!link) return tg(env, "sendMessage", { chat_id, text: "Instagram havolasini yuboring." });

  // Yolg'iz emoji Telegramda animatsiya bo'lib ko'rinadi
  const wait = await tg(env, "sendMessage", { chat_id, text: "⏳" });
  await tg(env, "sendChatAction", { chat_id, action: "upload_video" });
  try {
    await download(link, chat_id, env);
  } finally {
    if (wait.ok) await tg(env, "deleteMessage", { chat_id, message_id: wait.result.message_id });
  }
}

async function download(link, chat_id, env) {
  const isStory = /instagram\.com\/stories\//i.test(link);
  const path = await resolvePath(link);
  if (!path) return tg(env, "sendMessage", { chat_id, text: "Havolani ochib bo'lmadi. Uni brauzerda oching va manzil qatoridagi havolani yuboring." });

  if (await sendCached(path, chat_id, env)) return;
  if (path.startsWith("/p/") && (await sendAlbum(path, chat_id, env))) return;

  // Hamma xizmat bir vaqtda so'raladi, birinchi javob bergani ishlatiladi
  let pending = PROXIES.map((host, id) => ({
    id,
    job: findMedia(`https://${host}${path}`)
      .catch(() => null)
      .then((media) => ({ id, media })),
  }));

  while (pending.length) {
    const { id, media } = await Promise.race(pending.map((p) => p.job));
    pending = pending.filter((p) => p.id !== id);
    if (!media) continue;
    const method = media.type === "video" ? "sendVideo" : "sendPhoto";
    const res = await tg(env, method, { chat_id, [media.type]: media.url, caption: CAPTION, reply_markup: buttons(path) });
    if (res.ok) return remember(env, path, [{ type: media.type, media: fileId(res.result), caption: CAPTION }]);
    console.log(PROXIES[id], res.description);
  }

  const text = isStory
    ? "Bu story'ni yuklab bo'lmadi. Bepul xizmatlar ko'p story'larni ocholmaydi."
    : `Faylni yuborib bo'lmadi. Shu havolani sinab ko'ring:\nhttps://${PROXIES[0]}${path}`;
  return tg(env, "sendMessage", { chat_id, text });
}

// Kesh: yuborilgan fayllarning Telegram file_id'si KV'da saqlanadi (CACHE ulanmagan bo'lsa, o'tkazib yuboriladi)
const fileId = (m) => m?.video?.file_id || m?.photo?.at(-1)?.file_id;

async function remember(env, path, items) {
  if (!env.CACHE || items.some((item) => !item.media)) return;
  await env.CACHE.put("v4:" + path, JSON.stringify(items));
}

async function sendCached(path, chat_id, env) {
  const items = await env.CACHE?.get("v4:" + path, "json");
  if (!items) return false;
  if (items.length === 1) {
    const [{ type, media, caption }] = items;
    const method = type === "video" ? "sendVideo" : "sendPhoto";
    return (await tg(env, method, { chat_id, [type]: media, caption, reply_markup: buttons(path) })).ok;
  }
  const res = await tg(env, "sendMediaGroup", { chat_id, media: items });
  if (res.ok) await albumTextButton(path, chat_id, env);
  return res.ok;
}

// Karusel: avval Instagram'ning embed sahifasidan, keyin yordamchi xizmatlardan hamma rasmni yig'adi
async function sendAlbum(path, chat_id, env) {
  const sources = [
    () => fromEmbed(path),
    ...PROXIES.map((host) => () => fromProxy((n) => `https://${host}${path}${n}`)),
    ...PROXIES.map((host) => () => fromProxy((n) => `https://${host}${path}?img_index=${n}`)),
  ];

  for (const source of sources) {
    const items = await source().catch(() => []);
    if (items.length < 2) continue;
    items[0].caption = CAPTION;

    // Bitta albomga 10 tagacha sig'adi, ko'pi bo'lsa bir nechta albom yuboriladi
    const saved = [];
    for (let i = 0; i < items.length; i += 10) {
      const group = items.slice(i, i + 10);
      const res =
        group.length > 1
          ? await tg(env, "sendMediaGroup", { chat_id, media: group })
          : await tg(env, group[0].type === "video" ? "sendVideo" : "sendPhoto", { chat_id, [group[0].type]: group[0].media });
      if (!res.ok) {
        console.log(res.description);
        break;
      }
      [res.result].flat().forEach((m, j) => saved.push({ ...group[j], media: fileId(m) }));
    }
    if (!saved.length) continue;

    if (saved.length === items.length && items.length <= 10) await remember(env, path, saved);
    await albumTextButton(path, chat_id, env);
    return true;
  }
  return false;
}

async function fromEmbed(path) {
  const r = await fetch(`https://www.instagram.com${path}embed/captioned/`, {
    headers: { "User-Agent": "Mozilla/5.0" },
    signal: AbortSignal.timeout(6000),
  });
  const html = (await r.text()).replace(/\\+\//g, "/").replace(/\\+"/g, '"').replace(/\\+u0026/g, "&");
  const start = html.indexOf('"edge_sidecar_to_children"');
  if (start < 0) return [];
  return html
    .slice(start)
    .split('"node":')
    .slice(1)
    .map((node) => {
      const video = node.match(/"video_url":"(https:[^"]+)"/)?.[1];
      const media = video || node.match(/"display_url":"(https:[^"]+)"/)?.[1];
      return media && { type: video ? "video" : "photo", media };
    })
    .filter(Boolean);
}

async function fromProxy(pageUrl) {
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) => findMedia(pageUrl(i + 1)).catch(() => null))
  );
  const items = [];
  const seen = new Set();
  for (const media of results) {
    if (!media) break;
    const key = new URL(media.url).pathname;
    if (seen.has(key)) break;
    seen.add(key);
    items.push({ type: media.type, media: media.url });
  }
  return items;
}

// Telegram albomga tugma qo'shmaydi, shuning uchun tugma alohida xabarda yuboriladi
const albumTextButton = (path, chat_id, env) =>
  tg(env, "sendMessage", { chat_id, text: "👆", reply_markup: { inline_keyboard: [[textButton(path)]] } });

async function onButton(query, env) {
  if (query.data.startsWith("t:")) return sendPostText(query, env);
  return sendAsFile(query, env);
}

async function sendPostText(query, env) {
  await tg(env, "answerCallbackQuery", { callback_query_id: query.id, text: "⏳" });
  const { text, report } = await findText(query.data.slice(2));
  return tg(env, "sendMessage", {
    chat_id: query.message.chat.id,
    text: text ? text.slice(0, 4000) : `Post matnini olib bo'lmadi.\nTekshiruv:\n${report.join("\n")}`,
  });
}

// Matn bir nechta manbadan qidiriladi; topilmasa, har biri nima qaytargani ko'rsatiladi
async function findText(path) {
  const id = path.split("/")[2];
  const sources = [
    ["embed", `https://www.instagram.com/p/${id}/embed/captioned/`, "Mozilla/5.0"],
    ["instagram", `https://www.instagram.com/p/${id}/`, "facebookexternalhit/1.1"],
    ...PROXIES.flatMap((host) => [
      [host, `https://${host}${path}`, "Discordbot/2.0"],
      [host, `https://${host}${path}`, UA],
    ]),
  ];
  const report = [];

  const jobs = sources.map(async ([name, url, agent]) => {
    let status = "ulanmadi";
    try {
      const r = await fetch(url, { headers: { "User-Agent": agent }, redirect: "manual", signal: AbortSignal.timeout(6000) });
      status = r.status;
      if (r.ok) {
        const html = await r.text();
        const text = name === "embed" ? embedText(html) : metaText(html, name);
        if (text) return text;
        status = "matn yo'q";
      }
    } catch (e) {
      console.log(name, e.message);
    }
    report.push(`${name}: ${status}`);
    throw new Error("topilmadi");
  });

  const text = await Promise.any(jobs).catch(() => "");
  return { text, report };
}

function metaText(html, name) {
  const tags = html.match(/<meta[^>]+>/gi) || [];
  const tag = tags.find((t) => /(property|name)=["'](og|twitter):description["']/i.test(t));
  const text = decode(tag?.match(/content=(["'])([\s\S]*?)\1/i)?.[2] || "").trim();
  // Instagram matn oldiga layk va sana qo'shadi: faqat qo'shtirnoq ichi olinadi
  return name === "instagram" ? text.match(/:\s*"([\s\S]*)"\.?$/)?.[1] || "" : text;
}

function embedText(html) {
  const caption = html.match(/<div class="Caption">([\s\S]*?)(?:<div class="CaptionComments"|<\/div>)/)?.[1];
  if (!caption) return "";
  const text = caption
    .replace(/<a class="CaptionUsername"[\s\S]*?<\/a>/, "")
    .replace(/<br\s*\/?>/g, "\n")
    .replace(/<[^>]+>/g, "");
  return decode(text).trim();
}

function decode(text) {
  const names = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };
  return text.replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, code) => {
    if (code[0] !== "#") return names[code] ?? all;
    const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return n <= 0x10ffff ? String.fromCodePoint(n) : all;
  });
}

// Tugma bosilganda video yoki rasmni fayl ko'rinishida qayta yuboradi
async function sendAsFile(query, env) {
  const msg = query.message;
  const media = msg?.video || msg?.photo?.at(-1);
  await tg(env, "answerCallbackQuery", { callback_query_id: query.id, text: "⏳" });
  if (!media) return;

  const chat_id = msg.chat.id;
  const info = await tg(env, "getFile", { file_id: media.file_id });
  if (!info.ok)
    return tg(env, "sendMessage", { chat_id, text: "Fayl 20 MB dan katta. Videoni ochib, ⋮ → Galereyaga saqlash tugmasini bosing." });

  await tg(env, "sendChatAction", { chat_id, action: "upload_document" });
  const file = await fetch(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${info.result.file_path}`);
  const form = new FormData();
  form.append("chat_id", String(chat_id));
  form.append("disable_content_type_detection", "true");
  form.append("document", await file.blob(), msg.video ? "instagram.mp4" : "instagram.jpg");
  await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendDocument`, { method: "POST", body: form });
}

// /share/ havolalarini haqiqiy post manziliga aylantiradi
async function resolvePath(link) {
  if (/\/share\//i.test(link)) link = (await unshare(link)) || (await unshareViaProxy(link));
  const story = link?.match(/instagram\.com\/stories\/([A-Za-z0-9_.]+)\/(\d+)/i);
  if (story) return `/stories/${story[1]}/${story[2]}/`;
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

// Instagram bloklasa, share havolani yordamchi xizmatlar orqali ochib ko'ramiz
async function unshareViaProxy(link) {
  const path = new URL(link).pathname;
  for (const host of PROXIES) {
    try {
      const r = await fetch(`https://${host}${path}`, {
        headers: { "User-Agent": "Mozilla/5.0" },
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      const location = r.headers.get("Location") || "";
      if (/instagram\.com\/(?:[\w.]+\/)?(p|reel|reels|tv|stories)\//i.test(location)) return location;
    } catch (e) {
      console.log(host, e.message);
    }
  }
  return null;
}

async function findMedia(pageUrl) {
  const r = await fetch(pageUrl, { headers: { "User-Agent": UA }, redirect: "manual", signal: AbortSignal.timeout(8000) });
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
