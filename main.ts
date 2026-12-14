// Tidepool untuk sprint enam jam ini: kolam kecil yang tenang
// di tengah pasar meme coin yang berisik dan cepat mati.
// Entrypoint ini sengaja tipis — seluruh keputusan dagang
// hidup di strategy.ts agar bisa diuji dan diaudit terpisah,
// sementara SDK vendored menangani protokol replay resmi.
// Modal paper sepuluh SOL, tanpa jaringan, tanpa rahasia.
// Strategi ditulis ulang fresh: momentum selektif, anti-rug,
// take-profit bertingkat, trailing, dan cooldown per mint.

import { runBot } from "./vendor/makefun-bot.ts";
import { createStrategy, DEFAULT_PARAMS } from "./strategy.ts";

if (!DEFAULT_PARAMS) throw new Error("params missing");
const bot = createStrategy(DEFAULT_PARAMS);

const result = await runBot(bot);
console.error(`tidepool done: batches=${result?.batches ?? "n/a"}`);
