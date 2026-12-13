// The demo project's "dev server": a small checkout page that changes when the demo agent edits it.
import fs from 'node:fs'
import http from 'node:http'
const state = () => { try { return Number(fs.readFileSync(`${process.env.HOME}/.page`, 'utf8')) || 1 } catch { return 1 } }
const lamp = (a, b) => `<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="12" fill="var(--soft)"/><path d="${a}" fill="var(--ink)"/><path d="${b}" fill="none" stroke="var(--ink)" stroke-width="2.5" stroke-linecap="round"/></svg>`
const page = () => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Checkout · Lantern</title><style>
:root{--bg:#fff;--ink:#171717;--mute:#525252;--line:#e5e5e5;--soft:#f5f5f5;color-scheme:light dark}@font-face{font-family:Inter;src:url(/inter.woff2);font-weight:100 900}@media(prefers-color-scheme:dark){:root{--bg:#171717;--ink:#fafafa;--mute:#a3a3a3;--line:#404040;--soft:#262626}}
*{box-sizing:border-box;margin:0}body{background:var(--bg);color:var(--ink);font:15px/1.5 "Inter","Segoe UI",system-ui,sans-serif;padding:20px 28px 20px;-webkit-font-smoothing:antialiased}
header{display:flex;justify-content:space-between;font-weight:600;letter-spacing:-.01em}header span{color:var(--mute);font-weight:400}h1{font-size:28px;letter-spacing:-.025em;line-height:1.15;margin:16px 0 10px}
h2{font-size:15px;font-weight:600;margin:16px 0 8px}.item{display:flex;align-items:center;gap:14px;padding:6px 0}.item svg{width:48px;height:48px}.item b{font-weight:500;display:block}.item small{color:var(--mute);font-size:13.5px}.item em{margin-left:auto;font-style:normal;font-variant-numeric:tabular-nums}
.two{display:grid;grid-template-columns:1fr 1fr;gap:12px}label{display:block;font-size:13.5px;color:var(--mute)}label i{display:block;font-style:normal;color:var(--ink);font-size:15px;border:1px solid var(--line);border-radius:9px;padding:9px 12px;margin-top:5px}
.opt{display:flex;gap:12px;align-items:center;border:1px solid var(--line);border-radius:11px;padding:11px 14px}.opt.on{border-color:var(--ink);box-shadow:inset 0 0 0 1px var(--ink)}.opt s{width:16px;height:16px;border-radius:50%;border:1.5px solid var(--mute)}.opt.on s{border:5px solid var(--ink)}.opt small{color:var(--mute);display:block;font-size:13.5px;line-height:1.35}.opt em{margin-left:auto;font-style:normal}
.total{display:flex;justify-content:space-between;border-top:1px solid var(--line);margin-top:18px;padding-top:14px;font-weight:600;font-size:17px;font-variant-numeric:tabular-nums}button{width:100%;margin-top:12px;background:var(--ink);color:var(--bg);border:0;border-radius:11px;font-family:inherit;font-size:15.5px;font-weight:600;line-height:1;padding:15px}
#delivery{display:grid;grid-template-rows:0fr;transition:grid-template-rows .5s cubic-bezier(.2,.8,.2,1),opacity .4s;opacity:0}#delivery>div{overflow:hidden}#delivery.on{grid-template-rows:1fr;opacity:1}</style>
<header>Lantern<span>Bag (2)</span></header><h1>Checkout</h1>
<div class="item">${lamp('M22 14h20l6 20H16z', 'M32 34v16M22 51h20')}<div><b>Harbour table lamp</b><small>Brass</small></div><em>£54</em></div>
<div class="item">${lamp('M20 30a12 12 0 0 1 24 0z', 'M32 8v10M26 36h12')}<div><b>Cove pendant</b><small>Linen</small></div><em>£30</em></div>
<h2>Address</h2><div class="two"><label>Name<i>Ada Reed</i></label><label>Postcode<i>BN1 4QX</i></label></div>
<div id="delivery"><div><h2>Delivery</h2><div class="two"><div class="opt"><s></s><div>Standard<small>3–5 days</small></div><em>Free</em></div><div class="opt on"><s></s><div>Express<small>Tomorrow</small></div><em>£6</em></div></div></div></div>
<div class="total"><span>Total</span><span id="sum">£84</span></div><button>Pay <span id="pay">£84</span></button>
<script>const set=(v)=>{const on=v>1;delivery.classList.toggle('on',on);sum.textContent=pay.textContent=on?'£90':'£84'};set(${state()});setInterval(async()=>set(Number(await(await fetch('/state')).text())),250)</script></html>`
http.createServer((q, r) => { if (q.url === '/state') return r.end(String(state())); if (q.url === '/inter.woff2') return fs.createReadStream('/opt/switchboard/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2').pipe(r); r.setHeader('content-type', 'text/html; charset=utf-8'); r.end(page()) }).listen(3000, '127.0.0.1')
console.log('\n   \x1b[1m▲ Next.js 16.0.0\x1b[0m\n   - Local:    http://localhost:3000/checkout\n\n \x1b[32m✓\x1b[0m Ready in 412ms')
process.on('SIGINT', () => process.exit(0))
