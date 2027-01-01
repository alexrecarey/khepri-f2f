// The updater's pages' styles (html.js): the "Comlog" look Alex picked
// (ruling R26, 2027-01-01), after Infinity the Meta. Phone first (no
// sideways scroll at 320 px), AA contrast on its dark ground, focus always
// visible, and no motion for one who asked for less.
export const STYLE = `:root{
  --bg:#06080B;--panel:#0A0E13;--card:#0C1117;--rule:#1B2530;--hair:#141C24;
  --ink:#EAF4FA;--text:#C9D6E0;--mid:#ABB8C4;--dim:#98A6B3;--faint:#7E8D9B;--control:#5A6876;
  --cyan:#3DE0F0;--cyan-hi:#8EEFF8;--amber:#FFA33D;--red:#FF5A4E;--red-hi:#FF8A80;
  --display:'Michroma',system-ui,sans-serif;--data:'JetBrains Mono',ui-monospace,monospace;--body:'Barlow Semi Condensed',system-ui,sans-serif;
  --scan:repeating-linear-gradient(0deg,rgba(61,224,240,.028) 0 1px,transparent 1px 3px);
}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--scan),var(--bg);color:var(--text);font:400 1rem/1.5 var(--body);-webkit-font-smoothing:antialiased;font-synthesis:none}
main{overflow-wrap:anywhere}
a{color:var(--cyan)}
:focus-visible{outline:2px solid var(--ink);outline-offset:3px}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.wrap{max-width:1200px;margin:0 auto;padding:0 16px 56px}
.nw{white-space:nowrap}
.id{font-family:var(--data);font-variant-numeric:tabular-nums}
.lbl{font:400 .75rem/1.35 var(--data);letter-spacing:.1em;text-transform:uppercase;color:var(--faint)}

/* A tone's shape: check, triangle, cross, pause, spinner, hollow square */
.sig{display:inline-block;flex:none;width:.8em;height:.8em;background:currentColor;vertical-align:-.05em}
.sig.ok{clip-path:polygon(12% 46%,0 62%,40% 100%,100% 22%,86% 8%,40% 70%)}
.sig.warn{clip-path:polygon(50% 0,100% 100%,0 100%)}
.sig.bad{clip-path:polygon(18% 0,50% 32%,82% 0,100% 18%,68% 50%,100% 82%,82% 100%,50% 68%,18% 100%,0 82%,32% 50%,0 18%)}
.sig.paused{background:linear-gradient(90deg,currentColor 0 34%,transparent 34% 66%,currentColor 66%)}
.sig.run{background:none;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:spin 1.1s linear infinite}
.sig.off,.sig.none{background:none;border:2px solid currentColor}
.st-ok,.st-run{color:var(--cyan)}.st-warn,.st-paused{color:var(--amber)}.st-bad{color:var(--red)}.st-off,.st-none{color:var(--faint)}

/* Masthead */
.top{display:flex;align-items:center;gap:12px;padding:20px 0 16px;border-bottom:1px solid var(--rule)}
.brand{margin:0;font:400 1.0625rem/1 var(--display);letter-spacing:.02em;text-transform:uppercase;color:var(--ink);white-space:nowrap}
.brand b{font-weight:400;color:var(--cyan)}

/* The first screen */
.hero{position:relative;margin-top:22px;padding:6px 14px 4px;--br:var(--cyan)}
.hero.attn{--br:var(--amber)}
.hero::before,.hero::after,.hero>.bb::before,.hero>.bb::after{content:'';position:absolute;width:14px;height:14px;pointer-events:none}
.hero::before{left:0;top:0;border-left:1px solid var(--br);border-top:1px solid var(--br)}
.hero::after{right:0;top:0;border-right:1px solid var(--br);border-top:1px solid var(--br)}
.hero>.bb::before{left:0;bottom:0;border-left:1px solid var(--br);border-bottom:1px solid var(--br)}
.hero>.bb::after{right:0;bottom:0;border-right:1px solid var(--br);border-bottom:1px solid var(--br)}
.hero>.sweep{position:absolute;left:14px;right:14px;top:0;height:1px;background:var(--br);opacity:0;animation:sweep 1.6s ease-out .2s 1}
.signal{display:flex;align-items:baseline;gap:10px;margin:20px 0 12px;font:400 .75rem/1.5 var(--data);letter-spacing:.14em;text-transform:uppercase}
.signal::before{content:'';flex:none;width:8px;height:8px;background:currentColor;animation:blink 2.4s steps(2,jump-none) infinite}
.headline{margin:0 0 14px;font:400 clamp(1.5rem,7.4vw,3.1rem)/1.15 var(--display);color:var(--ink);overflow-wrap:normal}
.readouts{display:grid;grid-template-columns:1fr 1fr;margin:0}
.ro{min-width:0;padding:14px 10px 14px 0;border-bottom:1px solid var(--rule);container-type:inline-size}
.ro.wide{grid-column:1/-1}
.ro dd{margin:0}
/* Smaller in a narrow cell: its longest word, UNREADABLE (10 characters of .6em), beside its sign (.8rem and the gap), never breaks */
.ro .v{display:flex;align-items:center;gap:9px;margin:6px 0 3px;font:700 1.375rem/1.15 var(--data);font-size:min(1.375rem,calc((100cqi - 24px) / 6));color:var(--ink);text-transform:uppercase;font-variant-numeric:tabular-nums}
.ro .v.idv{font-size:1.0625rem;font-weight:400;text-transform:none}
.ro .v .sig{font-size:1rem}
.ro .s{font-size:.875rem;color:var(--dim)}

/* What needs the owner */
.issues{list-style:none;margin:6px 0 10px;padding:0}
.issue{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:8px 12px;padding:12px 0 14px 14px;border-left:2px solid currentColor;border-bottom:1px solid var(--rule)}
.issue+.issue{margin-top:10px}
.issue .tag{justify-self:start}
.issue p,.issue .go{grid-column:1/-1}
.issue h3{margin:0;font:400 1.25rem/1.25 var(--body);color:var(--ink)}
.issue p{margin:0;color:var(--mid);font-size:.9375rem}
.issue .go{margin-top:4px}
.issue .go>a.btn:not(:first-child){margin-top:12px}

/* Tags and buttons */
.tag{display:inline-flex;align-items:center;gap:7px;padding:5px 8px;border:1px solid currentColor;font:700 .75rem/1 var(--data);letter-spacing:.1em;text-transform:uppercase;white-space:nowrap}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:10px;min-height:44px;padding:10px 18px;border:1px solid var(--control);background:transparent;color:var(--ink);
  font:700 .8125rem/1.2 var(--data);letter-spacing:.12em;text-transform:uppercase;text-decoration:none;cursor:pointer;text-align:center;flex-wrap:wrap;overflow-wrap:normal}
.btn .id{white-space:nowrap}
.btn:hover{border-color:var(--cyan);color:var(--cyan)}
.btn.primary{background:var(--cyan);border-color:var(--cyan);color:var(--bg)}
.btn.primary:hover{background:var(--cyan-hi);color:var(--bg)}
.btn.warn{border-color:var(--amber);color:var(--amber)}
.btn.warn:hover{background:var(--amber);color:var(--bg)}
form{margin:0}
.act{display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px;margin-top:14px}
.act .note{margin:0;font-size:.875rem;color:var(--dim)}

/* Panels */
.grid{margin-top:26px}
.panel{position:relative;background:var(--panel);border:1px solid var(--rule);padding:14px 16px 16px;margin:0 0 16px}
.panel.edge-warn,.panel.edge-paused{border-left:2px solid var(--amber)}
.panel.edge-bad{border-left:2px solid var(--red)}
.ph{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin:0 0 10px;min-height:28px}
.ph h2{margin:0;font:400 .8125rem/1.3 var(--display);letter-spacing:.06em;text-transform:uppercase;color:var(--ink)}
.facts{margin:0}
.facts>div{display:grid;grid-template-columns:6.5rem minmax(0,1fr);gap:4px 12px;padding:8px 0;border-top:1px solid var(--hair)}
.facts dt{padding-top:2px}
.facts dd{margin:0;color:var(--text);font-size:.9375rem;min-width:0}
.explain{margin:12px 0 0;padding:2px 0 2px 12px;border-left:2px solid var(--cyan);color:var(--dim);font-size:.9375rem}
.alert{margin:12px 0 0;padding:2px 0 2px 12px;border-left:2px solid var(--amber);color:var(--text);font-size:.9375rem}
.sub{margin:12px 0 0;padding:10px 12px;background:var(--card);border:1px solid var(--hair)}
.sub p{margin:4px 0 0;font-size:.9375rem;color:var(--mid)}
.subject{margin:2px 0 0;font:400 1.1875rem/1.35 var(--body);color:var(--ink)}
.empty{margin:4px 0 8px;color:var(--dim)}
.answer p{margin:0 0 14px}

/* Snapshots */
.snaps{width:100%;border-collapse:collapse;margin-top:14px;font-size:.9375rem}
.snaps th{padding:8px 12px 8px 0;text-align:left;font:400 .75rem/1.3 var(--data);letter-spacing:.1em;text-transform:uppercase;color:var(--faint);border-bottom:1px solid var(--rule)}
.snaps td{padding:6px 12px 6px 0;border-bottom:1px solid var(--hair);vertical-align:middle}
.snaps td.sid{font-family:var(--data);color:var(--ink)}
.snaps tr.is-live td{background:rgba(61,224,240,.05)}
.snaps tr.is-live td:first-child{box-shadow:inset 2px 0 0 var(--cyan);padding-left:10px}
.vd{display:inline-flex;align-items:center;gap:7px;min-height:44px;font-family:var(--data);font-size:.875rem}
a.vd{text-decoration:underline;text-underline-offset:3px}
.again{color:var(--dim);font-size:.875rem}
.livebadge{display:inline-flex;align-items:center;gap:8px;min-height:32px;padding:0 10px;background:var(--cyan);color:var(--bg);font:700 .75rem/1 var(--data);letter-spacing:.14em;text-transform:uppercase}
.does{display:block;margin-top:4px;font-size:.8125rem;color:var(--dim)}
.arm summary{list-style:none}
.arm summary::-webkit-details-marker{display:none}
.btn.danger{color:var(--red);border-color:var(--red);background:repeating-linear-gradient(-45deg,rgba(255,90,78,.14) 0 6px,transparent 6px 12px)}
.btn.danger:hover{background:var(--red);color:var(--bg)}
.btn.danger.solid{background:var(--red);color:var(--bg)}
.btn.danger.solid:hover{background:var(--red-hi)}
.arm[open]>summary.btn.danger{color:var(--ink);border-color:var(--control);background:transparent}
.arm[open]>summary.btn.danger:hover{border-color:var(--cyan);color:var(--cyan)}
.arm[open]>summary .sig,.arm[open]+.does{display:none}
.arm .when-open,.arm[open] .when-shut{display:none}
.arm[open] .when-open{display:inline}
.arm-body{margin-top:10px;padding:12px;border:1px solid var(--red);background:rgba(255,90,78,.06);max-width:22rem}
.arm-body p{margin:0 0 10px;font-size:.9375rem;color:var(--text)}
.arm-body strong{display:block;margin-bottom:4px;color:var(--red);font:700 .8125rem/1.3 var(--data);letter-spacing:.08em;text-transform:uppercase}
.pager{display:flex;flex-wrap:wrap;gap:10px;margin-top:14px}

@keyframes spin{to{transform:rotate(1turn)}}
@keyframes blink{50%{opacity:.35}}
@keyframes sweep{0%{opacity:.9;top:0}100%{opacity:0;top:100%}}
@media (prefers-reduced-motion:reduce){
  .signal::before,.hero>.sweep,.sig.run{animation:none}
  .sig.run{border-right-color:currentColor;border-style:dotted}
}

@media (max-width:719px){
  .snaps thead{display:none}
  .snaps,.snaps tbody,.snaps tr,.snaps td{display:block;width:100%}
  .snaps tr{border:1px solid var(--rule);margin-bottom:12px;padding:4px 12px 10px;background:var(--card)}
  .snaps tr.is-live{border-color:var(--cyan)}
  .snaps tr.is-live td,.snaps tr.is-live td:first-child{background:none;box-shadow:none;padding-left:0}
  .snaps td{display:grid;grid-template-columns:7.5rem minmax(0,1fr);gap:10px;align-items:center;padding:4px 0;border:0}
  .snaps td::before{content:attr(data-l);font:400 .75rem/1.3 var(--data);letter-spacing:.1em;text-transform:uppercase;color:var(--faint)}
  .snaps td.sid{display:block;padding:10px 0 8px;margin-bottom:4px;border-bottom:1px solid var(--rule);font-size:1rem}
  .snaps td.cta,.snaps td[colspan]{display:block;padding-top:10px}
  .snaps td.sid::before,.snaps td.cta::before,.snaps td[colspan]::before{content:none}
}
@media (max-width:389px){
  .facts>div{grid-template-columns:1fr;gap:2px}
  .snaps td{grid-template-columns:6.25rem minmax(0,1fr)}
  .brand{font-size:.9375rem}
}
@media (min-width:720px){
  .facts>div{grid-template-columns:8.25rem minmax(0,1fr)}
  .wrap{padding:0 32px 64px}
  .hero{padding:10px 26px 8px}
  .readouts{grid-template-columns:1.7fr 1fr 1fr 1fr 1fr}
  .ro.wide{grid-column:auto}
  .ro{padding:16px 16px 16px 0;border-bottom:0;border-top:1px solid var(--rule)}
  .issues{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}
  .issue+.issue{margin-top:0}
  .issue{align-content:start}
}
@media (min-width:900px){
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-bottom:20px}
  .grid .panel{margin:0}
  .stack{display:flex;flex-direction:column;gap:20px}
  .stack .panel:last-child{flex:1}
}`;
