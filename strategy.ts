// Tidepool — strategi paper trading pump.fun untuk sprint enam jam.
//
// Konteks yang membentuk desain ini (dari kit kompetisi):
//   - Modal paper 10 SOL, tanpa jaringan, replay deterministik dua kali:
//     tidak boleh membaca jam, environment, atau Math.random. Semua
//     keputusan hanya fungsi dari hello, batch, slot, dan event chain.
//   - Maksimal 5 posisi terbuka, dan total buy pada satu mint dalam satu
//     reply dibatasi 1% dari reserve SOL riil kurva. Artinya ukuran posisi
//     praktis ditentukan likuiditas: mint ber-reserve 5 SOL hanya bisa
//     dibeli 0,05 SOL, mint 30 SOL bisa 0,30 SOL. Kapasitas beli karena
//     itu ikut dinilai, bukan hanya arah harga.
//   - Guardrail: round trip minimal 0,01 SOL pada minimal 20 coin berbeda
//     dan drawdown maksimal 50%. Strategi harus rajin berputar (turnover)
//     dan tidak boleh membiarkan satu posisi membusuk sampai akhir.
//   - Biaya kurva sekitar 125 bps per sisi plus fee transaksi per order,
//     dengan latensi dua slot. Momentum yang dibeli harus cukup kuat
//     untuk membayar biaya pulang-pergi dan slippage latensi.
//
// Pendekatan: scalping momentum selektif. Beli hanya mint yang sudah
// membuktikan ada pembeli sungguhan (reserve riil cukup, banyak wallet
// unik, arus buy mendominasi, harga naik dalam jendela pendek), lalu
// keluar cepat lewat take-profit bertingkat, trailing stop, stop-loss
// keras, dan time stop. Heuristik anti-rug menolak mint yang creator-nya
// sudah membuang, reserve-nya terkuras dari puncak, atau deployer-nya
// serial. Setiap mint yang selesai masuk cooldown agar modal berputar ke
// coin baru dan kuota 20 coin tercapai secara alami.

import {
  LAMPORTS_PER_SOL,
  type Batch,
  type Bot,
  type BotState,
  type Curve,
  type Fill,
  type OrderInput,
  type Pubkey,
} from "./vendor/makefun-bot.ts";

/** Semua knob strategi dalam satu tempat agar mudah diaudit dan diuji. */
export interface StrategyParams {
  /** Reserve SOL riil minimum agar mint layak dibeli (likuiditas nyata). */
  minRealReserveSol: number;
  /** Di atas ini kurva mendekati migrasi; ruang naik sempit, lewati. */
  maxRealReserveSol: number;
  /** Umur minimum sejak CreateEvent, dalam slot, sebelum boleh dibeli. */
  minAgeSlots: number;
  /** Mint yang lebih tua dari ini dianggap basi untuk sprint enam jam. */
  maxAgeSlots: number;
  /** Jumlah TradeEvent minimum yang harus sudah terlihat. */
  minTradesSeen: number;
  /** Jumlah wallet pembeli unik minimum (anti wash-trading satu wallet). */
  minUniqueBuyers: number;
  /** Skor minimum (0..100) untuk membuka posisi. */
  minScore: number;
  /** Skor yang dianggap kuat: ukuran lebih besar, slippage lebih longgar. */
  strongScore: number;
  /** Batas posisi terbuka versi strategi (tetap tunduk pada caps hello). */
  maxPositions: number;
  /** Buy baru maksimum per batch, agar tidak masuk bergerombol. */
  maxBuysPerBatch: number;
  /** Buy terkecil; di atas ambang round trip 0,01 SOL dengan margin. */
  minBuySol: number;
  /** Buy terbesar absolut per posisi, berapa pun skornya. */
  maxBuySol: number;
  /** Rasio nilai posisi terhadap biaya yang memicu stop-loss penuh. */
  stopLossRatio: number;
  /** Tiga tingkat take-profit sebagai rasio terhadap biaya. */
  takeProfitRatios: readonly number[];
  /** Fraksi sisa token yang dijual pada tiap tingkat take-profit. */
  takeProfitFractions: readonly number[];
  /** Trailing aktif setelah rasio puncak mencapai nilai ini. */
  trailingActivateRatio: number;
  /** Jarak trailing dari puncak: jual semua bila turun sejauh ini. */
  trailingDistance: number;
  /** Umur posisi maksimum sebelum dijual paksa demi turnover. */
  timeStopSlots: number;
  /** Cooldown mint setelah keluar, dalam slot. */
  cooldownSlots: number;
  /** Cooldown lebih panjang setelah keluar rugi. */
  lossCooldownSlots: number;
  /** Maksimum berapa kali satu mint boleh dimasuki selama sprint. */
  maxEntriesPerMint: number;
  /** Toleransi slippage buy biasa, dalam bps. */
  buySlippageBps: number;
  /** Toleransi slippage sell biasa (take-profit), dalam bps. */
  sellSlippageBps: number;
  /** Toleransi slippage sell mendesak (stop-loss / drain), dalam bps. */
  urgentSellSlippageBps: number;
  /** Drawdown ekuitas yang menghentikan buy baru sepenuhnya. */
  drawdownPauseRatio: number;
  /** Drawdown ekuitas yang memangkas ukuran buy menjadi separuh. */
  drawdownShrinkRatio: number;
}

export const DEFAULT_PARAMS: StrategyParams = Object.freeze({
  minRealReserveSol: 1.8,
  maxRealReserveSol: 68,
  minAgeSlots: 20,
  maxAgeSlots: 9000,
  minTradesSeen: 12,
  minUniqueBuyers: 7,
  minScore: 58,
  strongScore: 74,
  maxPositions: 5,
  maxBuysPerBatch: 2,
  minBuySol: 0.012,
  maxBuySol: 0.35,
  stopLossRatio: 0.82,
  takeProfitRatios: Object.freeze([1.38, 1.85, 2.6]),
  takeProfitFractions: Object.freeze([0.4, 0.5, 0.6]),
  trailingActivateRatio: 1.3,
  trailingDistance: 0.16,
  timeStopSlots: 1500,
  cooldownSlots: 300,
  lossCooldownSlots: 700,
  maxEntriesPerMint: 2,
  buySlippageBps: 800,
  sellSlippageBps: 1000,
  urgentSellSlippageBps: 1500,
  drawdownPauseRatio: 0.4,
  drawdownShrinkRatio: 0.25,
});

/** Biaya kurva gabungan yang diasumsikan saat menilai nilai posisi. */
const ASSUMED_FEE_BPS = 125n;
/** Ambang round trip guardrail: buy minimal 0,01 SOL. */
const ROUND_TRIP_MIN_LAMPORTS = LAMPORTS_PER_SOL / 100n;
/** Perkiraan panjang jendela enam jam dalam slot (sekitar 0,4 detik/slot). */
const SPRINT_SLOTS_ESTIMATE = 54_000;
/** Target coin berbeda: guardrail 20, kita kejar margin di atasnya. */
const DISTINCT_TARGET = 26;

// ------------------------------------------------------------------ helper

/** Jepit nilai ke rentang [lo, hi]. */
function clamp(value: number, lo: number, hi: number): number {
  if (value < lo) return lo;
  if (value > hi) return hi;
  return value;
}

/** Konversi SOL (float kecil) ke lamports bigint tanpa kejutan presisi. */
function solToLamports(sol: number): bigint {
  return BigInt(Math.round(sol * 1_000_000_000));
}

/** Lamports ke SOL float; hanya untuk skor dan rasio, bukan akuntansi. */
function lamportsToSol(lamports: bigint): number {
  return Number(lamports) / 1_000_000_000;
}

/** Nilai terkecil dari dua bigint. */
function minBig(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

/**
 * Harga spot kurva dalam SOL per token (skala bebas): rasio reserve
 * virtual quote terhadap reserve virtual token. Hanya dipakai untuk
 * perubahan relatif antarwaktu, jadi satuan absolutnya tidak penting.
 */
function spotPrice(curve: Curve): number {
  if (curve.virtual_token_reserves <= 0n) return 0;
  return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
}

/**
 * Perkiraan hasil jual seluruh token ke kurva saat ini, setelah biaya
 * kurva yang diasumsikan. Rumus constant-product: menjual T token ke
 * reserve virtual (Vq, Vt) mengeluarkan Vq * T / (Vt + T) quote.
 * Ini nilai likuidasi yang jujur, bukan harga spot kali jumlah token,
 * sehingga rasio untung/rugi tidak menggelembung oleh price impact.
 */
function liquidationValueLamports(curve: Curve, tokenAmount: bigint): bigint {
  if (tokenAmount <= 0n) return 0n;
  if (curve.virtual_token_reserves <= 0n || curve.virtual_quote_reserves <= 0n) return 0n;
  const gross =
    (curve.virtual_quote_reserves * tokenAmount) /
    (curve.virtual_token_reserves + tokenAmount);
  return (gross * (10_000n - ASSUMED_FEE_BPS)) / 10_000n;
}

/** Skor 0..1 yang naik mulus dari 0 di `lo` ke 1 di `hi`. */
function ramp(value: number, lo: number, hi: number): number {
  if (hi <= lo) return value >= hi ? 1 : 0;
  return clamp((value - lo) / (hi - lo), 0, 1);
}

/** Skor 0..1 berbentuk tenda: 0 di luar [lo, hi], 1 di dataran [peakLo, peakHi]. */
function tent(value: number, lo: number, peakLo: number, peakHi: number, hi: number): number {
  if (value <= lo || value >= hi) return 0;
  if (value < peakLo) return ramp(value, lo, peakLo);
  if (value > peakHi) return 1 - ramp(value, peakHi, hi);
  return 1;
}

// ------------------------------------------------------- keadaan per mint

/** Satu trade ringkas untuk jendela arus (flow) terakhir. */
interface RecentTrade {
  slot: number;
  isBuy: boolean;
  sol: number;
  user: Pubkey;
}

/** Titik harga berkala untuk mengukur momentum beberapa jendela. */
interface PricePoint {
  slot: number;
  price: number;
}

/**
 * Statistik yang kita kumpulkan sendiri dari event chain per mint.
 * BotState hanya menyimpan reserve terakhir; arus, konsentrasi wallet,
 * dan perilaku creator harus diturunkan dari TradeEvent yang lewat.
 */
interface MintStats {
  mint: Pubkey;
  creator: Pubkey | null;
  createdSlot: number | null;
  firstSeenSlot: number;
  lastTradeSlot: number;
  trades: number;
  buys: number;
  sells: number;
  buyVolumeSol: number;
  sellVolumeSol: number;
  /** Wallet pembeli unik (dibatasi ukurannya demi memori). */
  buyers: Set<Pubkey>;
  /** Volume buy per wallet untuk konsentrasi pembeli terbesar. */
  buyerVolumeSol: Map<Pubkey, number>;
  creatorBuySol: number;
  creatorSellSol: number;
  /** Reserve riil tertinggi yang pernah terlihat (deteksi pengurasan). */
  peakRealReserveSol: number;
  firstPrice: number;
  lastPrice: number;
  /** Sell tunggal terbesar dan kapan terjadinya. */
  largestSellSol: number;
  largestSellSlot: number;
  /** Rentetan buy beruntun terakhir (persistence tekanan beli). */
  buyStreak: number;
  recent: RecentTrade[];
  prices: PricePoint[];
  /** Bendera nama/simbol yang berbau penipuan klaim/airdrop. */
  suspiciousName: boolean;
  complete: boolean;
}

/** Catatan posisi terbuka versi strategi, melengkapi data akun harness. */
interface PositionMeta {
  mint: Pubkey;
  entrySlot: number;
  /** Total SOL yang dibelanjakan untuk posisi ini (semua buy terisi). */
  totalCostLamports: bigint;
  /** Total SOL yang sudah kembali dari sell terisi. */
  realizedLamports: bigint;
  /** Token yang pernah dibeli; untuk menilai round trip selesai. */
  boughtTokens: bigint;
  /** Token yang sudah dijual lewat fill. */
  soldTokens: bigint;
  /** Reserve riil saat masuk; patokan deteksi pengurasan likuiditas. */
  entryRealReserveSol: number;
  /** Creator sell kumulatif saat masuk; delta sesudahnya = dump. */
  creatorSellAtEntrySol: number;
  /** Rasio nilai/biaya tertinggi yang pernah terlihat. */
  peakRatio: number;
  /** Tingkat take-profit berikutnya yang belum dieksekusi. */
  tpStage: number;
  /** True bila order jual-penuh sedang menunggu fill. */
  exiting: boolean;
  /** True setelah posisi benar-benar terlihat di akun. */
  seenHeld: boolean;
}

/** Tujuan sebuah order yang kita kirim, dikenali lagi lewat client_id. */
interface OrderPurpose {
  kind: "buy" | "take-profit" | "exit";
  mint: Pubkey;
  /** Untuk take-profit: tingkat yang sedang dieksekusi. */
  stage: number;
}

/** Hasil penilaian satu mint sebagai kandidat beli. */
interface Candidate {
  mint: Pubkey;
  score: number;
  realReserveSol: number;
  momentumShort: number;
  buyShare: number;
}

// ---------------------------------------------------------------- strategi

/** Kata pada nama/simbol yang sering dipakai umpan klaim palsu. */
const SUSPICIOUS_WORDS = ["airdrop", "claim", "free", "giveaway", "presale", "official"];

/**
 * Implementasi Bot. Semua keadaan internal diturunkan murni dari event
 * dan fill yang diterima, sehingga dua eksekusi replay menghasilkan
 * log aksi yang identik byte demi byte.
 */
class TidepoolStrategy implements Bot {
  readonly params: StrategyParams;
  /** Statistik per mint dari event yang sudah lewat. */
  readonly stats = new Map<Pubkey, MintStats>();
  /** Metadata posisi terbuka per mint. */
  readonly metas = new Map<Pubkey, PositionMeta>();
  /** Order terkirim yang belum teresolusi, menurut client_id kita. */
  readonly purposes = new Map<string, OrderPurpose>();
  /** Slot kapan mint boleh dimasuki lagi setelah keluar. */
  readonly cooldownUntil = new Map<Pubkey, number>();
  /** Berapa kali mint sudah dimasuki (buy terisi). */
  readonly entriesPerMint = new Map<Pubkey, number>();
  /** Mint yang round trip-nya sudah selesai di atas ambang guardrail. */
  readonly roundTripMints = new Set<Pubkey>();
  /** Jumlah mint yang dibuat tiap creator (deteksi deployer serial). */
  readonly creatorCreates = new Map<Pubkey, number>();
  /** Creator yang pernah terlihat membuang tokennya sendiri. */
  readonly creatorDumpers = new Set<Pubkey>();

  capitalLamports = 10n * LAMPORTS_PER_SOL;
  maxPositionsCap = 5;
  firstSlot: number | null = null;
  lastSlot = -1;
  orderCounter = 0;
  ordersPlaced = 0;
  fillsSeen = 0;
  peakEquityLamports = 0n;
  lossStreak = 0;
  pauseBuysUntilSlot = -1;
  batchesSeen = 0;

  constructor(params: StrategyParams) {
    this.params = params;
  }

  onHello(state: BotState): void {
    this.capitalLamports = BigInt(state.hello.capital.lamports);
    this.peakEquityLamports = this.capitalLamports;
    // Hormati caps harness walau params meminta lebih banyak posisi.
    this.maxPositionsCap = Math.min(this.params.maxPositions, state.hello.caps.max_open_positions);
    console.error(
      `tidepool hello: capital=${lamportsToSol(this.capitalLamports)} SOL ` +
        `maxPositions=${this.maxPositionsCap} latency=${state.hello.latency_slots} slot`,
    );
  }

  onDone(state: BotState): void {
    console.error(
      `tidepool done: batches=${this.batchesSeen} orders=${this.ordersPlaced} ` +
        `fills=${this.fillsSeen} roundTripMints=${this.roundTripMints.size} ` +
        `cash=${lamportsToSol(state.cash)} SOL`,
    );
  }

  /** Buat statistik kosong untuk mint yang baru pertama terlihat. */
  freshStats(mint: Pubkey, slot: number): MintStats {
    const created: MintStats = {
      mint,
      creator: null,
      createdSlot: null,
      firstSeenSlot: slot,
      lastTradeSlot: slot,
      trades: 0,
      buys: 0,
      sells: 0,
      buyVolumeSol: 0,
      sellVolumeSol: 0,
      buyers: new Set<Pubkey>(),
      buyerVolumeSol: new Map<Pubkey, number>(),
      creatorBuySol: 0,
      creatorSellSol: 0,
      peakRealReserveSol: 0,
      firstPrice: 0,
      lastPrice: 0,
      largestSellSol: 0,
      largestSellSlot: -1,
      buyStreak: 0,
      recent: [],
      prices: [],
      suspiciousName: false,
      complete: false,
    };
    this.stats.set(mint, created);
    return created;
  }

  statsFor(mint: Pubkey, slot: number): MintStats {
    return this.stats.get(mint) ?? this.freshStats(mint, slot);
  }

  /**
   * Serap semua event batch ini ke statistik internal. BotState sudah
   * memperbarui reserve kurva sebelum onBatch dipanggil, jadi harga dan
   * reserve yang dibaca di sini adalah keadaan pasca-event.
   */
  ingestEvents(state: BotState, batch: Batch): void {
    for (const event of batch.events) {
      if (event.event === "CreateEvent") {
        const s = this.statsFor(event.mint, event.slot);
        s.creator = event.creator;
        s.createdSlot = event.slot;
        const label = `${event.name} ${event.symbol}`.toLowerCase();
        s.suspiciousName = SUSPICIOUS_WORDS.some((word) => label.includes(word));
        const creates = (this.creatorCreates.get(event.creator) ?? 0) + 1;
        this.creatorCreates.set(event.creator, creates);
      } else if (event.event === "TradeEvent") {
        this.ingestTrade(state, event.mint, event.slot, event.is_buy, event.user,
          lamportsToSol(BigInt(event.sol_amount)), event.creator);
      } else {
        const s = this.statsFor(event.mint, event.slot);
        s.complete = true;
      }
    }
  }

  /** Perbarui statistik satu mint dari satu TradeEvent. */
  ingestTrade(
    state: BotState,
    mint: Pubkey,
    slot: number,
    isBuy: boolean,
    user: Pubkey,
    sol: number,
    creator: Pubkey,
  ): void {
    const s = this.statsFor(mint, slot);
    if (s.creator === null) s.creator = creator;
    s.trades += 1;
    s.lastTradeSlot = slot;
    if (isBuy) {
      s.buys += 1;
      s.buyVolumeSol += sol;
      s.buyStreak += 1;
      // Batasi set wallet agar memori tetap kecil pada mint yang ramai;
      // di atas 256 pembeli unik, angka pastinya tidak lagi menentukan.
      if (s.buyers.size < 256) s.buyers.add(user);
      if (s.buyerVolumeSol.size < 256 || s.buyerVolumeSol.has(user)) {
        s.buyerVolumeSol.set(user, (s.buyerVolumeSol.get(user) ?? 0) + sol);
      }
      if (user === s.creator) s.creatorBuySol += sol;
    } else {
      s.sells += 1;
      s.sellVolumeSol += sol;
      s.buyStreak = 0;
      if (sol > s.largestSellSol) {
        s.largestSellSol = sol;
        s.largestSellSlot = slot;
      }
      if (user === s.creator) {
        s.creatorSellSol += sol;
        // Creator yang membuang cukup besar ditandai permanen: mint
        // berikutnya dari wallet yang sama ikut dicurigai.
        if (s.creatorSellSol >= 0.5) this.creatorDumpers.add(user);
      }
    }
    s.recent.push({ slot, isBuy, sol, user });
    if (s.recent.length > 48) s.recent.splice(0, s.recent.length - 48);

    const curve = state.curves.get(mint);
    if (curve !== undefined) {
      const reserveSol = lamportsToSol(curve.real_quote_reserves);
      if (reserveSol > s.peakRealReserveSol) s.peakRealReserveSol = reserveSol;
      const price = spotPrice(curve);
      if (price > 0) {
        if (s.firstPrice === 0) s.firstPrice = price;
        s.lastPrice = price;
        const lastPoint = s.prices[s.prices.length - 1];
        if (lastPoint === undefined || slot - lastPoint.slot >= 4) {
          s.prices.push({ slot, price });
          if (s.prices.length > 80) s.prices.splice(0, s.prices.length - 80);
        } else {
          lastPoint.price = price;
        }
      }
    }
  }

  /**
   * Serap fill yang teresolusi sejak batch sebelumnya. Fill buy membuka
   * atau menambah metadata posisi; fill sell mencatat realisasi. Order
   * yang ditolak/gagal membatalkan asumsi optimistis kita (misalnya
   * tingkat take-profit yang sudah terlanjur dinaikkan).
   */
  ingestFills(state: BotState, batch: Batch): void {
    for (const fill of batch.fills) {
      this.fillsSeen += 1;
      const purpose = this.purposes.get(fill.client_id);
      if (purpose !== undefined) this.purposes.delete(fill.client_id);
      if (fill.status !== "filled") {
        this.rollbackFailedOrder(fill, purpose);
        continue;
      }
      if (fill.side === "buy") this.recordBuyFill(state, fill);
      else this.recordSellFill(fill);
    }
  }

  /** Batalkan perubahan optimistis dari order yang tidak terisi. */
  rollbackFailedOrder(fill: Fill, purpose: OrderPurpose | undefined): void {
    if (purpose === undefined) return;
    const meta = this.metas.get(purpose.mint);
    if (meta === undefined) return;
    if (purpose.kind === "take-profit") {
      // Tingkat ini belum benar-benar terjual; coba lagi nanti bila
      // harga masih di atas ambangnya.
      meta.tpStage = Math.min(meta.tpStage, purpose.stage);
    } else if (purpose.kind === "exit") {
      meta.exiting = false;
    }
    void fill;
  }

  /** Catat buy terisi: buat metadata posisi bila belum ada. */
  recordBuyFill(state: BotState, fill: Fill): void {
    const curve = state.curves.get(fill.mint);
    const s = this.stats.get(fill.mint);
    let meta = this.metas.get(fill.mint);
    if (meta === undefined) {
      meta = {
        mint: fill.mint,
        entrySlot: fill.slot,
        totalCostLamports: 0n,
        realizedLamports: 0n,
        boughtTokens: 0n,
        soldTokens: 0n,
        entryRealReserveSol: curve === undefined ? 0 : lamportsToSol(curve.real_quote_reserves),
        creatorSellAtEntrySol: s === undefined ? 0 : s.creatorSellSol,
        peakRatio: 1,
        tpStage: 0,
        exiting: false,
        seenHeld: false,
      };
      this.metas.set(fill.mint, meta);
      this.entriesPerMint.set(fill.mint, (this.entriesPerMint.get(fill.mint) ?? 0) + 1);
    }
    meta.totalCostLamports += BigInt(fill.quote_lamports);
    meta.boughtTokens += BigInt(fill.token_amount);
  }

  /** Catat sell terisi, termasuk penutupan paksa oleh harness. */
  recordSellFill(fill: Fill): void {
    const meta = this.metas.get(fill.mint);
    if (meta === undefined) return;
    meta.realizedLamports += BigInt(fill.quote_lamports);
    meta.soldTokens += BigInt(fill.token_amount);
  }

  /**
   * Tutup buku posisi yang sudah tidak ada di akun dan tidak punya order
   * menggantung: tetapkan cooldown, nilai round trip, dan perbarui
   * rentetan rugi yang bisa menghentikan buy baru sementara.
   */
  settleClosedPositions(state: BotState): void {
    for (const [mint, meta] of [...this.metas.entries()]) {
      if (state.positions.has(mint)) {
        meta.seenHeld = true;
        continue;
      }
      if (!meta.seenHeld) continue; // buy mungkin belum teresolusi
      let hasPending = false;
      for (const pending of state.pending.values()) {
        if (pending.order.mint === mint) {
          hasPending = true;
          break;
        }
      }
      if (hasPending) continue;
      const pnl = meta.realizedLamports - meta.totalCostLamports;
      if (meta.totalCostLamports >= ROUND_TRIP_MIN_LAMPORTS && meta.soldTokens > 0n) {
        this.roundTripMints.add(mint);
      }
      const cooldown = pnl < 0n ? this.params.lossCooldownSlots : this.params.cooldownSlots;
      this.cooldownUntil.set(mint, state.slot + cooldown);
      if (pnl < 0n) {
        this.lossStreak += 1;
        // Empat kekalahan beruntun: pasar sedang melawan gaya kita,
        // berhenti membuka posisi baru selama sekitar 400 slot.
        if (this.lossStreak >= 4) {
          this.pauseBuysUntilSlot = state.slot + 400;
          this.lossStreak = 0;
        }
      } else {
        this.lossStreak = 0;
      }
      this.metas.delete(mint);
    }
  }

  /** Perkiraan ekuitas: kas ditambah nilai likuidasi semua posisi. */
  estimateEquityLamports(state: BotState): bigint {
    let equity = state.cash;
    for (const [mint, holding] of state.positions.entries()) {
      const curve = state.curves.get(mint);
      if (curve === undefined) continue;
      equity += liquidationValueLamports(curve, holding.token_amount);
    }
    return equity;
  }

  /** Drawdown dari puncak ekuitas yang pernah terlihat, 0..1. */
  currentDrawdown(state: BotState): number {
    const equity = this.estimateEquityLamports(state);
    if (equity > this.peakEquityLamports) this.peakEquityLamports = equity;
    if (this.peakEquityLamports <= 0n) return 0;
    const lost = this.peakEquityLamports - equity;
    if (lost <= 0n) return 0;
    return Number(lost) / Number(this.peakEquityLamports);
  }

  /**
   * Buang statistik mint lama yang tidak dipegang dan sudah lama tidak
   * berdagang, agar peta tidak tumbuh tanpa batas selama enam jam.
   */
  pruneStats(state: BotState): void {
    if (this.batchesSeen % 1000 !== 0) return;
    for (const [mint, s] of [...this.stats.entries()]) {
      if (state.positions.has(mint) || this.metas.has(mint)) continue;
      if (state.slot - s.lastTradeSlot > 10_000) this.stats.delete(mint);
    }
    if (this.creatorCreates.size > 4000) this.creatorCreates.clear();
  }

  /** Perubahan harga relatif selama `windowSlots` terakhir; 0 bila data kurang. */
  momentum(s: MintStats, slot: number, windowSlots: number): number {
    if (s.prices.length < 2 || s.lastPrice <= 0) return 0;
    const target = slot - windowSlots;
    let reference: PricePoint | undefined;
    for (let i = s.prices.length - 1; i >= 0; i -= 1) {
      const point = s.prices[i];
      if (point !== undefined && point.slot <= target) {
        reference = point;
        break;
      }
    }
    if (reference === undefined) {
      const earliest = s.prices[0];
      if (earliest === undefined || slot - earliest.slot < windowSlots / 2) return 0;
      reference = earliest;
    }
    if (reference.price <= 0) return 0;
    return s.lastPrice / reference.price - 1;
  }

  /** Ringkasan arus trade dalam jendela slot terakhir. */
  recentFlow(
    s: MintStats,
    slot: number,
    windowSlots: number,
  ): { buySol: number; sellSol: number; trades: number; uniqueBuyers: number } {
    let buySol = 0;
    let sellSol = 0;
    let trades = 0;
    const buyers = new Set<Pubkey>();
    for (const trade of s.recent) {
      if (slot - trade.slot > windowSlots) continue;
      trades += 1;
      if (trade.isBuy) {
        buySol += trade.sol;
        buyers.add(trade.user);
      } else {
        sellSol += trade.sol;
      }
    }
    return { buySol, sellSol, trades, uniqueBuyers: buyers.size };
  }

  /**
   * Nilai satu mint sebagai kandidat beli. Mengembalikan null bila ada
   * penolakan keras (anti-rug / likuiditas / kebasian), selain itu skor
   * 0..100 dari gabungan likuiditas, momentum, arus, dan partisipasi,
   * dikurangi penalti konsentrasi dan perilaku creator.
   *
   * `relax` menurunkan ambang likuiditas/partisipasi ketika kuota coin
   * berbeda terancam tidak tercapai menjelang akhir sprint.
   */
  assess(state: BotState, mint: Pubkey, relax: number): Candidate | null {
    const p = this.params;
    const curve = state.curves.get(mint);
    const s = this.stats.get(mint);
    if (curve === undefined || s === undefined) return null;
    if (curve.complete || s.complete) return null;
    if (state.positions.has(mint) || this.metas.has(mint)) return null;
    for (const pending of state.pending.values()) {
      if (pending.order.mint === mint) return null;
    }
    const slot = state.slot;
    const cooldown = this.cooldownUntil.get(mint) ?? -1;
    if (slot < cooldown) return null;
    if ((this.entriesPerMint.get(mint) ?? 0) >= p.maxEntriesPerMint) return null;

    const reserveSol = lamportsToSol(curve.real_quote_reserves);
    const minReserve = p.minRealReserveSol * (1 - 0.35 * relax);
    if (reserveSol < minReserve || reserveSol > p.maxRealReserveSol) return null;

    const bornSlot = s.createdSlot ?? curve.created_slot ?? s.firstSeenSlot;
    const age = slot - bornSlot;
    if (age < p.minAgeSlots || age > p.maxAgeSlots) return null;
    // Momentum harus segar: trade terakhir tidak boleh terlalu lama.
    if (slot - s.lastTradeSlot > 30) return null;
    if (s.trades < p.minTradesSeen) return null;
    if (s.buyers.size < Math.max(4, p.minUniqueBuyers - Math.round(3 * relax))) return null;

    // --- penolakan keras anti-rug -------------------------------------
    // Creator sudah membuang sebagian besar yang ia beli, atau membuang
    // dalam jumlah besar secara absolut: jangan jadi exit liquidity-nya.
    if (s.creatorSellSol > 0.3 && s.creatorSellSol > 0.5 * Math.max(s.creatorBuySol, 0.2)) {
      return null;
    }
    if (s.creator !== null && this.creatorDumpers.has(s.creator) && s.creatorSellSol > 0.1) {
      return null;
    }
    // Reserve terkuras jauh dari puncak: likuiditas sedang kabur.
    if (s.peakRealReserveSol > 0 && reserveSol < 0.62 * s.peakRealReserveSol) return null;
    // Sell tunggal raksasa baru-baru ini menandakan whale keluar.
    if (slot - s.largestSellSlot <= 60 && s.largestSellSol > 0.2 * reserveSol) return null;
    // Harga sudah berlipat terlalu jauh dari awal: sisa ruang kecil,
    // risiko membeli puncak besar.
    if (s.firstPrice > 0 && s.lastPrice / s.firstPrice > 10) return null;

    const flow = this.recentFlow(s, slot, 180);
    const flowTotal = flow.buySol + flow.sellSol;
    const buyShare = flowTotal > 0 ? flow.buySol / flowTotal : 0;
    // Arus terakhir didominasi penjual: momentum sudah berbalik.
    if (flowTotal > 0.5 && buyShare < 0.45) return null;

    const momentumShort = this.momentum(s, slot, 120);
    const momentumLong = this.momentum(s, slot, 600);
    if (momentumShort < -0.05) return null;

    // --- komponen skor 0..1 -------------------------------------------
    // Likuiditas: ideal 4..35 SOL; terlalu kecil tidak bisa diisi,
    // terlalu besar mendekati migrasi.
    const liquidityScore = tent(reserveSol, minReserve, 4, 35, p.maxRealReserveSol);
    // Kapasitas: seberapa besar posisi yang diizinkan cap 1% reserve.
    const capacitySol = lamportsToSol(state.maxBuyLamports(mint));
    const capacityScore = ramp(capacitySol, p.minBuySol, 0.18);
    // Umur: cukup tua untuk membuktikan pembeli, cukup muda untuk lari.
    const ageScore = tent(age, p.minAgeSlots, 60, 1800, p.maxAgeSlots);
    // Momentum pendek ideal +8%..+80%; di atas +200% kelelahan.
    const momentumScore =
      0.65 * tent(momentumShort, -0.02, 0.08, 0.8, 2.2) +
      0.35 * tent(momentumLong, -0.05, 0.15, 1.6, 4.5);
    // Arus buy ideal 58%..85%; 100% satu arah justru mencurigakan.
    const flowScore = flowTotal > 0 ? tent(buyShare, 0.45, 0.58, 0.85, 0.99) : 0.3;
    // Partisipasi: banyak wallet unik dan trade yang rapat.
    const uniqueScore = ramp(s.buyers.size, p.minUniqueBuyers, 45);
    const velocityScore = ramp(flow.trades, 3, 22);
    const recentUniqueScore = ramp(flow.uniqueBuyers, 2, 12);
    const streakScore = ramp(s.buyStreak, 1, 7);

    let score =
      100 *
      (0.16 * liquidityScore +
        0.12 * capacityScore +
        0.08 * ageScore +
        0.24 * momentumScore +
        0.16 * flowScore +
        0.09 * uniqueScore +
        0.07 * velocityScore +
        0.05 * recentUniqueScore +
        0.03 * streakScore);

    // --- penalti -------------------------------------------------------
    // Konsentrasi: satu wallet mendominasi volume buy.
    let topBuyerSol = 0;
    for (const volume of s.buyerVolumeSol.values()) {
      if (volume > topBuyerSol) topBuyerSol = volume;
    }
    if (s.buyVolumeSol > 0) {
      const topShare = topBuyerSol / s.buyVolumeSol;
      if (topShare > 0.35) score -= 18 * ramp(topShare, 0.35, 0.8);
    }
    // Creator memegang porsi buy yang besar: ia bisa membuang kapan saja.
    if (s.buyVolumeSol > 0 && s.creatorBuySol / s.buyVolumeSol > 0.25) {
      score -= 10 * ramp(s.creatorBuySol / s.buyVolumeSol, 0.25, 0.7);
    }
    if (s.creatorSellSol > 0.05) score -= 8;
    // Deployer serial: wallet yang sama meluncurkan banyak mint.
    if (s.creator !== null) {
      const creates = this.creatorCreates.get(s.creator) ?? 1;
      if (creates >= 4) score -= Math.min(15, 3 * (creates - 3));
      if (this.creatorDumpers.has(s.creator)) score -= 12;
    }
    if (s.suspiciousName) score -= 6;
    // Reserve sudah turun cukup jauh dari puncak walau belum fatal.
    if (s.peakRealReserveSol > 0) {
      const drain = 1 - reserveSol / s.peakRealReserveSol;
      if (drain > 0.15) score -= 14 * ramp(drain, 0.15, 0.38);
    }
    // Harga sudah naik berlipat: kurangi selera mengejar.
    if (s.firstPrice > 0) {
      const multiple = s.lastPrice / s.firstPrice;
      if (multiple > 3) score -= 10 * ramp(multiple, 3, 10);
    }
    // Mint yang pernah dimasuki kurang berharga untuk kuota coin baru.
    if ((this.entriesPerMint.get(mint) ?? 0) > 0) score -= 5;
    else if (this.roundTripMints.size < DISTINCT_TARGET) score += 3;

    return { mint, score, realReserveSol: reserveSol, momentumShort, buyShare };
  }

  /** client_id deterministik berikutnya untuk order yang kita kirim. */
  nextClientId(prefix: string): string {
    this.orderCounter += 1;
    return `${prefix}${this.orderCounter}`;
  }

  /** Apakah ada order menggantung (buy/sell) untuk mint ini. */
  hasPending(state: BotState, mint: Pubkey): boolean {
    for (const pending of state.pending.values()) {
      if (pending.order.mint === mint) return true;
    }
    return false;
  }

  /**
   * Bangun order sell dan catat tujuannya. Fraksi 1 berarti jual semua
   * token yang dipegang; fraksi lebih kecil untuk take-profit bertingkat.
   * Sisa yang terlalu kecil (dust) sekalian dijual semua agar slot posisi
   * bebas dan round trip tercatat bersih.
   */
  buildSell(
    mint: Pubkey,
    heldTokens: bigint,
    fraction: number,
    urgent: boolean,
    purpose: OrderPurpose,
  ): OrderInput | null {
    if (heldTokens <= 0n) return null;
    let amount: bigint;
    if (fraction >= 1) {
      amount = heldTokens;
    } else {
      amount = (heldTokens * BigInt(Math.round(fraction * 10_000))) / 10_000n;
      const remainder = heldTokens - amount;
      if (remainder <= heldTokens / 20n) amount = heldTokens;
    }
    if (amount <= 0n) return null;
    const clientId = this.nextClientId(purpose.kind === "exit" ? "x" : "t");
    this.purposes.set(clientId, purpose);
    this.ordersPlaced += 1;
    return {
      side: "sell",
      client_id: clientId,
      mint,
      token_amount: amount,
      max_slippage_bps: urgent ? this.params.urgentSellSlippageBps : this.params.sellSlippageBps,
    };
  }

  /**
   * Putuskan exit untuk semua posisi terbuka. Urutan pemeriksaan dari
   * yang paling mendesak: kurva selesai (harness yang menutup), stop-loss
   * keras, pengurasan likuiditas, dump creator, tekanan jual, trailing,
   * take-profit bertingkat, lalu time stop / stagnasi.
   */
  decideExits(state: BotState, orderBudget: number): OrderInput[] {
    const p = this.params;
    const orders: OrderInput[] = [];
    // Urutan mint deterministik agar log aksi stabil antar-eksekusi.
    const heldMints = [...state.positions.keys()].sort();
    for (const mint of heldMints) {
      if (orders.length >= orderBudget) break;
      const holding = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (holding === undefined || curve === undefined) continue;
      if (curve.complete) continue; // harness menutup posisi ini sendiri
      if (this.hasPending(state, mint)) continue;

      let meta = this.metas.get(mint);
      if (meta === undefined) {
        // Posisi tanpa metadata (mis. fill buy terlewat): buat catatan
        // konservatif dari data akun agar tetap terkelola exit-nya.
        meta = {
          mint,
          entrySlot: state.slot,
          totalCostLamports: holding.cost_lamports,
          realizedLamports: 0n,
          boughtTokens: holding.token_amount,
          soldTokens: 0n,
          entryRealReserveSol: lamportsToSol(curve.real_quote_reserves),
          creatorSellAtEntrySol: this.stats.get(mint)?.creatorSellSol ?? 0,
          peakRatio: 1,
          tpStage: 0,
          exiting: false,
          seenHeld: true,
        };
        this.metas.set(mint, meta);
      }
      if (meta.exiting) continue;

      const value = liquidationValueLamports(curve, holding.token_amount);
      const remainingCost = holding.cost_lamports;
      const ratio = remainingCost > 0n ? Number(value) / Number(remainingCost) : 1;
      if (ratio > meta.peakRatio) meta.peakRatio = ratio;
      const age = state.slot - meta.entrySlot;
      const reserveSol = lamportsToSol(curve.real_quote_reserves);
      const s = this.stats.get(mint);

      const exitAll = (urgent: boolean): void => {
        const order = this.buildSell(mint, holding.token_amount, 1, urgent, {
          kind: "exit",
          mint,
          stage: meta.tpStage,
        });
        if (order !== null) {
          meta.exiting = true;
          orders.push(order);
        }
      };

      // 1) Stop-loss keras: potong kerugian sebelum jadi rug penuh.
      if (ratio <= p.stopLossRatio) {
        exitAll(true);
        continue;
      }
      // 2) Likuiditas terkuras jauh di bawah saat masuk.
      if (
        meta.entryRealReserveSol > 0 &&
        (reserveSol < 0.5 * meta.entryRealReserveSol || reserveSol < 0.7)
      ) {
        exitAll(true);
        continue;
      }
      // 3) Creator membuang setelah kita masuk.
      if (s !== undefined && s.creatorSellSol - meta.creatorSellAtEntrySol > 0.4) {
        exitAll(true);
        continue;
      }
      // 4) Tekanan jual mendominasi arus terakhir.
      if (s !== undefined) {
        const flow = this.recentFlow(s, state.slot, 120);
        const total = flow.buySol + flow.sellSol;
        if (total > 0.6 && flow.sellSol / total > 0.72 && ratio < 1.1) {
          exitAll(true);
          continue;
        }
      }
      // 5) Trailing stop setelah pernah untung cukup besar.
      if (
        meta.peakRatio >= p.trailingActivateRatio &&
        ratio <= meta.peakRatio * (1 - p.trailingDistance)
      ) {
        exitAll(false);
        continue;
      }
      // 6) Pernah naik lumayan lalu kembali ke sekitar impas: selamatkan.
      if (meta.peakRatio >= 1.18 && ratio <= 1.02 && age > 120) {
        exitAll(false);
        continue;
      }
      // 7) Take-profit bertingkat: kunci sebagian, biarkan sisanya lari.
      const tpRatio = p.takeProfitRatios[meta.tpStage];
      const tpFraction = p.takeProfitFractions[meta.tpStage];
      if (tpRatio !== undefined && tpFraction !== undefined && ratio >= tpRatio) {
        const stage = meta.tpStage;
        const order = this.buildSell(mint, holding.token_amount, tpFraction, false, {
          kind: "take-profit",
          mint,
          stage,
        });
        if (order !== null) {
          meta.tpStage = stage + 1;
          orders.push(order);
        }
        continue;
      }
      // 8) Time stop: posisi tua yang tidak membayar sewa slotnya.
      if (age >= p.timeStopSlots && ratio < 1.15) {
        exitAll(false);
        continue;
      }
      if (age >= p.timeStopSlots * 1.8) {
        exitAll(false);
        continue;
      }
      // 9) Stagnasi: cukup lama, sekitar impas, momentum memudar.
      if (age > 400 && ratio > 0.94 && ratio < 1.06 && s !== undefined) {
        if (this.momentum(s, state.slot, 240) < 0.01) {
          exitAll(false);
          continue;
        }
      }
    }
    return orders;
  }

  /**
   * Ukuran buy untuk kandidat berskor tertentu. Basisnya fraksi ekuitas
   * menurut tingkat skor, lalu dijepit oleh cap harness (1% reserve,
   * dengan margin 8% agar perubahan reserve tidak menolak order), batas
   * absolut per posisi, dan kas bebas. Mengembalikan 0n bila ukuran yang
   * mungkin berada di bawah minimum round trip yang aman.
   */
  sizeBuy(state: BotState, candidate: Candidate, drawdown: number): bigint {
    const p = this.params;
    const equity = this.estimateEquityLamports(state);
    let equityBps: number;
    if (candidate.score >= 82) equityBps = 220;
    else if (candidate.score >= p.strongScore) equityBps = 165;
    else if (candidate.score >= 66) equityBps = 115;
    else equityBps = 75;
    if (drawdown >= p.drawdownShrinkRatio) equityBps = Math.floor(equityBps / 2);

    let size = (equity * BigInt(equityBps)) / 10_000n;
    const capWithMargin = (state.maxBuyLamports(candidate.mint) * 92n) / 100n;
    size = minBig(size, capWithMargin);
    size = minBig(size, solToLamports(p.maxBuySol));
    // Sisakan kas untuk fee dan peluang berikutnya: satu buy tidak boleh
    // mengambil lebih dari seperempat kas bebas.
    const freeCash = state.freeCashLamports();
    if (freeCash <= 0n) return 0n;
    size = minBig(size, freeCash / 4n);
    // Fee transaksi order ini sendiri harus tertutup kas bebas.
    if (size + state.txFeeLamports() > freeCash) return 0n;
    if (size < solToLamports(p.minBuySol)) return 0n;
    return size;
  }

  /**
   * Seberapa longgar ambang masuk boleh dilonggarkan demi kuota coin
   * berbeda. Di awal sprint tidak ada kelonggaran; bila waktu berjalan
   * tetapi round trip masih jauh dari target, ambang diturunkan bertahap
   * agar guardrail 20 coin tidak gagal hanya karena terlalu pemilih.
   */
  quotaRelaxation(state: BotState): number {
    if (this.firstSlot === null) return 0;
    const elapsed = state.slot - this.firstSlot;
    const progress = clamp(elapsed / SPRINT_SLOTS_ESTIMATE, 0, 1);
    const have = this.roundTripMints.size + state.positions.size;
    if (have >= DISTINCT_TARGET) return 0;
    const expectedByNow = DISTINCT_TARGET * progress;
    if (have >= expectedByNow) return 0;
    const shortfall = (expectedByNow - have) / DISTINCT_TARGET;
    return clamp(shortfall * 1.6, 0, 1);
  }

  /**
   * Putuskan buy baru: nilai semua mint yang dikenal, urutkan menurut
   * skor (seri dipecahkan oleh mint agar deterministik), lalu isi slot
   * posisi yang bebas dengan kandidat terbaik yang ukurannya layak.
   */
  decideEntries(state: BotState, orderBudget: number): OrderInput[] {
    const p = this.params;
    if (orderBudget <= 0) return [];
    if (state.slot < this.pauseBuysUntilSlot) return [];
    const drawdown = this.currentDrawdown(state);
    if (drawdown >= p.drawdownPauseRatio) return [];

    const committed = state.committedPositionCount();
    const freeSlots = this.maxPositionsCap - committed;
    if (freeSlots <= 0) return [];

    const relax = this.quotaRelaxation(state);
    const minScore = p.minScore - 10 * relax;
    const candidates: Candidate[] = [];
    for (const mint of this.stats.keys()) {
      const candidate = this.assess(state, mint, relax);
      if (candidate !== null && candidate.score >= minScore) candidates.push(candidate);
    }
    candidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.mint < b.mint ? -1 : 1;
    });

    const orders: OrderInput[] = [];
    const maxBuys = Math.min(p.maxBuysPerBatch, freeSlots, orderBudget);
    for (const candidate of candidates) {
      if (orders.length >= maxBuys) break;
      const size = this.sizeBuy(state, candidate, drawdown);
      if (size <= 0n) continue;
      const clientId = this.nextClientId("b");
      this.purposes.set(clientId, { kind: "buy", mint: candidate.mint, stage: 0 });
      this.ordersPlaced += 1;
      orders.push({
        side: "buy",
        client_id: clientId,
        mint: candidate.mint,
        quote_lamports: size,
        // Kandidat kuat bergerak cepat; beri ruang slippage lebih besar
        // agar latensi dua slot tidak menolak fill yang masih sehat.
        max_slippage_bps:
          candidate.score >= p.strongScore ? p.buySlippageBps + 250 : p.buySlippageBps,
      });
    }
    return orders;
  }

  /**
   * Satu batch: serap event dan fill, tutup buku posisi selesai, lalu
   * putuskan exit lebih dulu (melindungi modal) dan entry sesudahnya
   * dengan sisa anggaran order per batch dari caps harness.
   */
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    this.batchesSeen += 1;
    if (this.firstSlot === null) this.firstSlot = batch.slot;
    this.lastSlot = batch.slot;
    this.ingestEvents(state, batch);
    this.ingestFills(state, batch);
    this.settleClosedPositions(state);
    this.pruneStats(state);

    const orderCap = state.hello.caps.max_orders_per_batch;
    const exits = this.decideExits(state, orderCap);
    const entries = this.decideEntries(state, orderCap - exits.length);
    return [...exits, ...entries];
  }
}

/**
 * Pabrik strategi yang dipakai main.ts. Params dapat diganti untuk
 * pengujian, tetapi entry kompetisi memakai DEFAULT_PARAMS apa adanya.
 */
export function createStrategy(params: StrategyParams = DEFAULT_PARAMS): Bot {
  return new TidepoolStrategy(params);
}
