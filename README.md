# openmic-relay

**[繁體中文](README.md) | [English](README.en.md)**

[OpenMic](https://github.com/hectorchanht/openmic)（活動用的即時匿名問答）的 Gun relay，以 Cloudflare Worker + Durable Object 運行。取代舊有的 Railway relay（`rushgun-relay-production.up.railway.app`）：其 container filesystem 並不持久，每次重啟，歷史紀錄即全部遺失。

## 架構

```
browser --wss--> /gun --Upgrade--> Worker --fetch--> GunRelay (Durable Object, id "gun")
                                                              |
                                              one REAL Gun instance + DAM mesh,
                                              shared by every connected peer
```

單靠普通 Worker 無法承載 Gun relay：每個 request 在各自的 isolate 執行，peer 之間永遠互不相見。Durable Object 提供**一個**長期存活的 isolate，內有**一個** Gun instance；入口 Worker 只負責將 `/gun` 的 websocket upgrade 轉發至唯一的 `GunRelay`。

## Mesh bridge 如何運作

沒有自製的 wire protocol，執行的是 Gun 自己的 code：

- `import Gun from 'gun/gun'` — 瀏覽器用的 core build，**不是** package main（`lib/server.js`）；後者會帶入只適用於 node 的 module（UDP multicast、`ws` server、rfs/radisk）。Core 已有完整的 graph + DAM mesh，不用任何 node builtin，因此無須 `nodejs_compat` 亦可乾淨地 bundle。
- `Gun.on('opt', root => root.opt.mesh = root.opt.mesh || Gun.Mesh(root))` 建立真正的 mesh，與 Gun 自己的 `lib/wire.js` transport 做法相同。
- 每個 client socket 成為一個 mesh peer：open 時 `mesh.hi(peer)`，收到訊息時 `mesh.hear(raw, peer)`，close/error 時 `mesh.bye(peer)`，並設 `peer.wire.send = raw => ws.send(raw)`。Gun 的 mesh 以 message id 去除重複，因此 broadcast fan-out 是安全的。
- `Gun({ WebSocket: false, localStorage: false, file: false })` — 不用內置 transport，不用磁碟（Workers 沒有 filesystem）。

（`src/relay.js` 記錄了一個怪癖：若以 `const Gun = require(...)` 載入，gun.js 的 UMD wrapper 會拋出 `ReferenceError: Gun is not defined`，故須保留 ESM import。）

## 持久性

記憶體內的 graph 會以 journal 形式寫入 Durable Object storage：

- 每 5 秒（有 socket 連線期間以 alarm 觸發）及每次 socket 關閉時，有變動的 soul 逐 key 寫入（`soul:<soul>`）；OpenMic 的資料只是極少量文字。
- 每次（重新）建構時，journal 以 wire-format graph fragment（`{ '#': id, put: { soul: { _: {#, >}, … } } }`）**經 mesh** 重播，保留原有的 HAM state timestamp。
- 閒置時（無 socket、無 outbound peer），DO 可以休眠；hibernate 期間不計 duration 費用。

## 舊資料承接

Gun 的 mesh sync 是 **pull-based**：撥號連接一個 peer，*不會*令對方把現有 graph 推送過來，因此全新的 relay 會由空白開始。承接分兩部分：

1. **`GUN_PEERS`**（以逗號分隔，`wrangler.toml` 的 `[vars]`）— DO 以 Workers `WebSocket` 連接清單上每個 relay，並接入 mesh，使過渡期間新舊兩邊的*即時*寫入持續互通。
2. **`GUN_IMPORT_URL`** — 一次性匯入。舊 relay 提供 `GET /export` → `{ soul: node, ... }`（已加入 [rushgun-relay](https://github.com/hectorchanht/rushgun-relay)）；DO 首次啟動時讀取，將每個 soul 經 mesh 重播（保留 HAM state timestamp），再如其他資料一樣寫入 journal。每個 URL 只匯入一次（於 storage 記錄）。

遷移已經完成，Railway relay 亦已不在，因此兩者均未設定。只在新一次遷移時設定，完成後即清除：outbound 連線會令 DO 一直保持喚醒。

## 本機開發及測試

```bash
npm install
npm run dev      # wrangler dev --local  (no Cloudflare login needed)
npm test         # real-Gun client test: two node clients through the relay
```

`npm test` 會在本機啟動 `wrangler dev`，然後：
1. client A 經 `ws://localhost:8787/gun` 寫入一個 post 及一票，
2. client B（另一個 process）讀回，證明 relay 的 fan-out 有效，
3. 終止 wrangler 再重啟，確認資料仍在（DO storage 保存於 `.wrangler/state`），證明 journal 及重播有效。

## 部署（dashboard，git integration）

Cloudflare API token 在某些環境不能使用，因此此 repo 改由 dashboard 部署：

1. Workers & Pages → Create → Connect to Git → `hectorchanht/openmic-relay` @ `main`。**Build command：留空。Deploy command：`npx wrangler deploy`。**
2. Settings → Bindings → Durable Objects：`wrangler.toml` 內的 `[[durable_objects.bindings]]` + `[[migrations]]` 已宣告 binding `GUN_RELAY` → class `GunRelay`（tag `v1`，`new_sqlite_classes`）。首次部署後，確認該 class 出現於 Durable Objects 之下。
3. Worker 的線上位址為 `https://openmic-relay.gowithin.workers.dev`，Gun protocol 在 `/gun`。
4. App（[openq](https://github.com/hectorchanht/openq)）在 `src/libs/peers.js` 寫明此 URL，其 `relay-watch` workflow 每 30 分鐘經 relay 寫入並讀回一次。更改 Worker 名稱或帳戶，即須同時更改該檔案。

## 成本

使用現有的 Workers Paid plan（$5/月）：Workers request（每月包 10M）、Durable Object request（每月包 1M，websocket message 按 20:1 計費）、DO duration（每月包 400k GB-s；一個大致閒置的 DO 即使全天候保持喚醒，亦約為每月 340k GB-s）、DO storage（包 5 GB-month；OpenMic 的 graph 只有數 KB）。**在 $5 plan 之上實際增加 $0**，Railway 的費用（試用期後約 $5/月）亦可省去。

## Endpoint

- `GET /` 或 `GET /gun` → `openmic gun relay is alive`
- `GET /healthz` → 由運行中的 DO 回傳 `{ ok, souls, peers, journaled, ts }`
- `WS /gun` → Gun protocol（app 所用）

## 授權

MIT
