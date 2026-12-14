# Tidepool — Bot Paper-Trading pump.fun yang Defensif

[![make.fun · u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/tqn-99/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/tqn-99/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

Kompetisi: https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe — hadiah $2, 8 dibayar, deadline 14 Des 2026 21:30 WIB.

Tidepool adalah bot paper-trading defensif untuk sprint pump.fun enam jam: modal paper 10 SOL, momentum defensif, seleksi masuk ketat, ukuran posisi kecil terbatas, keluar cepat tanpa negosiasi. Tanpa uang sungguhan, tanpa jaringan, tanpa rahasia di luar repositori ini. Rincian strategi dan hasil grade-local ada di STRATEGY.md.

## Cara tes lokal

Butuh Node.js 22. Entrypoint main.ts menjalankan strategi di strategy.ts lewat SDK vendored vendor/makefun-bot.ts (salinan byte-identik SDK kit resmi). Grade lokal memakai perintah grade-local dari kit resmi dengan --bot menunjuk repositori ini.
