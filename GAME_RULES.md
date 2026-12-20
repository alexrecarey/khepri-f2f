# Game rules (Infinity N5) — what the calculator relies on

Short notes; keep them current as rules come up. Code lives in `src/rules/`
(fireteam charts: `src/army/fireteams.js`). Checked against
[infinitythewiki.com](https://infinitythewiki.com/), which tracks N5.3.

Each ruling says who made it and when: `(Alex, <date>)`. Anyone may add or
change one, flagged `(proposed by <name>, <date>, awaiting Alex)` on its line
and in the code comment, with the rulings box ticked in the PR; Alex replaces
the flag with `(Alex, <date>)` when he confirms (AGENTS.md, "Rulings").

## Rolls
- d20 against a Success Value (SV). Roll ≤ SV succeeds; roll = SV is a critical. SV above 20 crits from 1 up.
- MODs total at most ±12. Fireteam +1 BS is a MOD and counts; Dodge PH=14 replaces the Attribute and doesn't.
  - When the cap bites, the app says so for every roll: a Dodge or Reset as much as an attack (Alex, 2026-10-23).
- SV below 1 is an automatic failure (clamp to 0, never 1). Out of range = 0.
- Face to Face: a success cancels the opponent's successes with a lower roll; a critical cancels all their non-critical successes.
- Direct Template: no roll, so nothing is opposed; each side's attack resolves on its own.
  - The app says so whenever either side fires a Direct Template, whatever the other side does: shoots, Dodges, Resets, No ARO or can't reach (Alex, 2026-10-23). Not when a zone blocks the template: it rolls nothing.
- ARO: Burst 1. Only Total Reaction and Neurocinetics keep their full Burst in ARO.
- Neurocinetics: Burst 1 in the Active Turn, Burst MODs included.
- BS Weapon (PH) / (WIP) (Grenades, Flash Pulse…) roll against PH / WIP; BS MODs still apply.
- X Visor: a −3 Range MOD becomes 0, a −6 becomes −3.

## Weapons the app picks for you
- Default weapon. Never a Jammer, Smoke or Forward Observer while there is another weapon (Forward Observer: Alex, 2026-12-13). Active: highest Burst, then Impact Template (Circular), then ammo. Reactive: a +SD weapon, then the farthest best range band, then Impact Template, then ammo. Changing the range never swaps the weapon.
- Ammo precedence: Plasma > EXP > DA > Viral > T2 > AP > Shock > N > E/M > Stun. Combined ammo ranks as its best part.
- Fire modes: Burst matters more than ammo; an Impact Template ("Blast") mode comes before Hit; DA over AP, AP over Shock; Boarding Pistol starts on its Direct Template.

## Weapon names
One formatter names a weapon on every screen (`src/army/names.js` `weaponName`; Alex, 2026-12-18).
- A loadout's ammo extra (AP, T2, Shock, Viral) is part of the weapon's name, where the language's Army writes it: "AP Combi Rifle", "Fusil Combi AP" (Alex, 2026-12-18).
- The ammo tag is per weapon, not per mode: none only when every mode already fires that ammo (an AP Rifle with AP); a MULTI weapon with AP is "AP MULTI Rifle" in all its modes, its AP Mode too. No loadout has one today (Alex, 2026-12-18).
- Ammo a skill adds (BS Attack (AP), BS Attack (T2), CC Attack (Shock)) is not part of the name: the ammo line of the ledger shows it (Alex, 2026-12-18). Nor of the mode word: the modes are worded from the loadout's weapons, before any skill, so a MULTI Rifle with BS Attack (T2) reads "AP | Shock | DA", not "AP+T2" (Alex, 2026-12-20).
- The saved roll, the share card and the ledger name the fire mode of every weapon with several, by the word its mode button says, in every language: its ammo ("MULTI HMG (EXP)", "MULTI Rifle (DA)", never the Army's "Anti-materiel"), or the mode's name where the ammo doesn't tell the modes apart ("Missile L. (Blast)", "Kobra Pistol (BS)") (Alex, 2026-12-18). A CC Mode is "CC" in every language, whatever the Army calls it: Spanish D-Charges "Cargas-D (CC)", not its "Arma CC" (Alex, 2026-12-20).

## Saves
- The target saves on d20 ≤ weapon PS + its ARM (BTS for some ammo). Each failed save is a wound.
- Plasma: one save with ARM and one with BTS.
- Cover: −3 to the attacker's SV, +3 to the target's saves. Direct and Blast templates ignore the +3.
- Nanoscreen = cover's MOD (doesn't stack with it). Limited Cover keeps only the +3 save. No Cover gets nothing.
- Marksmanship ignores the −3 from cover/Nanoscreen, not the +3 save.
- Immunity (ARM) / (BTS): on a save with that Attribute the hit is Normal Ammunition (one save, one wound, no halving, no ARM=0, State: Dead or Continuous Damage). Immunity (Enhanced) = both, so not a PH save (PARA). A hit it fully negates is still rolled and opposed, it just causes no saves; State: Stunned still applies.
- Vulnerability (X): no Immunity against that weapon: X in its English chart name (Viral Combi Rifle) or the loadout's X ammo (a Combi Rifle with Viral), never the name as shown.

## Skills and MODs
- Mimetism −3 / −6: MSV1 cancels 3, MSV2 and MSV3 cancel all.
- Albedo −3 / −6: only against attackers with MSV or Marksmanship, BS Attacks needing LoF.
- Smoke and White Noise between the troopers (Alex, 2026-10-13; chips in the range selector):
  - Smoke is a Zero Visibility Zone for troopers without MSV: they can't shoot through it, unless the other trooper attacks them through it (a template counts; a Dodge doesn't); then they shoot back at −6 (Poor Visibility Zone). If neither can see, nobody shoots.
  - MSV1 shoots through Smoke at −3 when it is attacked, −6 (Zero Visibility Zone) when the other trooper Dodges or does nothing. MSV2 and MSV3 ignore Smoke.
  - White Noise does the same to troopers WITH MSV (any level) or Marksmanship, always at −6; everyone else ignores it.
  - Sixth Sense (or a Fireteam of 5) cancels the Poor Visibility MOD of a trooper being attacked, not the Zero Visibility −6.
  - White Noise and Albedo stack. With Smoke and White Noise both up, every trooper is blocked by one of them, so nobody shoots.
  - A trooper with no LoF rolls nothing ("No LoF" in How the dice were built). A Direct Template needs LoF too: blocked unless attacked through the zone; once it can fire it rolls nothing, so no visibility MOD touches it (Alex, 2026-10-14). Dodging is unaffected: the zone neither adds nor removes a Dodge MOD, and No LoF's −3 still applies against the blocked attack (Alex, 2026-12-03).
- Dodge: PH (or PH=14), plus its bracketed MODs (+3 to itself, −3 to the opponent, +1SD, ARM +3 while Dodging).
  - A weapon's ARM = 0 wins over the Dodge's ARM +3.
- Bangbomb (+X): +X to Dodge Rolls, except against Template Weapons (Direct or Impact). It only counts against attackers in the user's LoF or ZoC (not a shot in the back). A toggle on the Dodge, for troopers with it (Alex, 2026-11-03): struck against a template. With No LoF a reactive only Dodges inside its ZoC (or under a template), where Bangbomb holds; a shot in the back in the Active Turn the calculator can't see, so the player leaves it off.
- No LoF (a side chip; Alex, 2026-10-31 and 2026-11-22): the attacker is outside the trooper's LoF (wiki: ARO, Dodge, Template Weapons, Traits).
  - ARO needs the attacker in the reactive's LoF or ZoC. So in ARO, against a shot from beyond the ZoC (8"), No ARO is the only choice: every other button is off and the pick reads as No ARO. Under a template it can still Dodge, from any distance.
  - Inside the ZoC, or under a template, it can't shoot back without LoF: only Dodge or No ARO; another pick reads as the Dodge. Derived, like a default weapon: the chip off gives the pick back.
  - Its Dodge takes −3 in ARO, or against a Template Weapon (Direct or Impact) in either turn. Only one −3, however many apply. Not in the Active Turn against a shot.
  - Silent (X) (Silenced Pistol, Tactical Bow: −6): the attacker's weapon adds X while it is inside the Dodger's ZoC (the 0–8" band), on top of the −3: −9 in ARO.
  - Behind a zone (Alex, 2026-12-03): the declared attack counts. When Smoke or White Noise blocks the attacker's LoF, the chip, its limits and the Dodge's −3 (and Silent) still apply; the blocked attacker still rolls nothing and adds no opposing MODs to the Dodge.
  - Shown on the reactive card while the active side shoots or uses a template (not a Comms or CC Attack); on the active card only on a Dodge it changes (a template, or a Silent weapon inside the ZoC). Not for a trooper with the Sixth Sense skill: its LoF is 360°.
  - A Fireteam of 5 gives Sixth Sense too, but both chips stay (Alex, 2026-11-23): with the team at 5 the No LoF chip limits nothing (any ARO, from any distance) and its −3 and Silent are struck by Sixth Sense's Dodge. While No LoF leaves only No ARO, the Fireteam chip still shows for a trooper that can join a team of 5.
    - The saved roll and the share card name the team only when it does something for a pick that is rolled (Alex, 2026-12-03): it gives the pick a Fireteam bonus, or a team of 5 is what lets the pick be made under No LoF (a CC Attack, a Direct Template, a Hacking Program...). A No ARO, forced by No LoF or chosen, never names it, though the chip shows.
  - MODs: they count toward the ±12 cap. A Deployable's −3 (Mines) isn't modelled.
- Suppressive Fire (a side chip; Alex, 2026-12-10; wiki, Suppressive Fire State). Code: `src/rules/suppressiveFire.js`, SF Mode in `src/rules/suppressiveFireMode.js`.
  - On the reactive card only (declaring an Order cancels the State), while its pick is a BS Attack with a weapon that has the Suppressive Fire Trait (a MULTI weapon's Anti-materiel Mode has none).
  - Any other ARO cancels the State (Alex, 2026-12-10): Dodge, No ARO and the other weapons stay open and roll as normal. Picking one drops the chip, as a gun drops Berserk; it shows again, off, on a Suppressive Fire weapon. A weapon pick keeps the chip only while the State is in effect, so one left on where it can't apply (a shared link's Dodge) is dropped by the next pick; so is one under No LoF lifted by a team of 5, where the pick (even the HMG already picked) is a declared reaction (Alex, 2026-12-12). Swapping sides drops it on both troopers. Under No LoF the State is kept, not dropped: it applies again when No LoF goes off (Alex, 2026-12-12), or when the attacker's pick means No LoF no longer limits (a CC Attack: SF against CC, Alex, 2026-12-10).
  - The weapon fires in SF Mode: B 3, kept in full in ARO, and Range 0 to 16", −3 to 24", out of range beyond. PS, Ammunition and Traits are the weapon's. No Burst bonus on top in SF Mode (the loadout's +1B, BS Attack (+1B); Alex, 2026-12-10). Neurocinetics' +1B in ARO isn't added either (Alex, 2026-12-11; Chaksa Auxiliars). Outside SF Mode, Total Reaction and Neurocinetics keep their Burst MODs.
  - The active trooper takes −3 on its Face to Face Roll (a shot, a CC Attack, a Hacking Program, a Smoke throw or a Dodge) while within 24". With a split range, the reactive's own distance decides both the SF Mode band and the −3 (Alex, 2026-12-10): the −3 is a MOD on the attacker's roll, the bands are the suppressing trooper's. A MOD: it counts toward the ±12 cap, and a Sixth Sense Dodge ignores it.
  - Against a CC Attack the chip stays (Alex, 2026-12-10): the reactive shoots the trooper charging in, so its CC Attack (with the −3) faces the SF Mode shot. Picking a CC weapon closes the range to 0-8" (base contact), SF Mode's 0 band.
  - Entering the State takes the trooper out of its Fireteam (Alex, 2026-12-10): it rolls as if in none (no +1 SD, +1 BS or Sixth Sense), the Fireteam chip is hidden and the ledger says why. Leaving the State (another pick) gives the team back.
  - No LoF wins: without LoF the trooper can't shoot, so while No LoF limits its choices the chip doesn't show and nothing of Suppressive Fire applies. A Fireteam of 5 doesn't lift No LoF for it: in the State it would be out of the team.
  - Enhanced Reaction (B 2 in ARO) is not offered: the SF Mode's B 3 is already kept.
  - Not modelled: a failed Guts Roll, Loss of Lieutenant and the States that cancel it.
- BS Attack (−X): the opponent takes −X whatever it does, while the attack is rolled. Warhorse ignores it.
- Surprise Attack (−X): the opponent takes −X on its Face to Face Roll in ARO. A player's choice (chip), active side only.
  - Combat Instinct ignores it (N5; in N4 this was part of Sixth Sense).
  - Multispectral Visor L3 always ignores it against a CC Attack. Against a BS Attack or a Hacking Program it ignores it only under table conditions, so the MOD applies and the player leaves the chip off when it doesn't (Alex).
  - Biometric Visor ignores it only against Impersonation / Holoecho attackers: not modelled.
- Sixth Sense (the skill, or a Fireteam of 5): in N5 it does **not** ignore Surprise Attack, but a trooper with it who Dodges takes no negative MODs at all, so a Surprise Attack or BS Attack against its Dodge does nothing. The struck MOD reads "Sixth Sense". (Its 360° LoF and Zero Visibility parts don't change a single roll.)
- Sapper: the trooper may be in a Foxhole (chip): Partial Cover (−3 / +3 like cover) and Mimetism (−3), which doesn't stack with its own Mimetism. One or the other: Foxhole or cover.
- A trooper starts in cover when picked, unless cover can't help it (No Cover); a Sapper starts in its Foxhole.

## Smoke and Eclipse Ammunition (thrown)
From the wiki (Smoke Ammunition, Eclipse Ammunition, Multispectral Visor, Dodge, Traits: Targetless, Reflective). Code: `src/rules/smoke.js`, `src/army/weapons.js` (isSmoke, kind 'smoke'). Not the Smoke chip above: that is a zone already on the table; this is the roll that puts one there.
- Smoke Grenades, Eclipse Grenades (BS Weapon (PH)), Smoke and Eclipse Grenade Launchers (BS) are weapon choices: a BS Attack, rolled, with the weapon's Range MODs. B1 in ARO like any shot.
- Targetless: thrown at a point, not at the enemy. None of the target's MODs apply (Mimetism, Albedo, cover, Nanoscreen, Targeted); the ledger strikes them "Targetless". The user's own BS Attack MODs do: Fireteam +1 BS / +1 SD (it is a BS Attack with a BS Weapon; Alex, 2026-11-23), loadout, BS Attack (−X) on the opponent, Surprise Attack.
- Non-lethal, no PS: no Saving Roll. Winning keeps the template on the table; losing (or failing a Normal Roll) removes it. A Critical only wins. The results show "Smoke placed" (or "Eclipse placed") in place of wounds; it takes nobody out of the fight.
- Face to Face against every enemy Attack that needs a Roll and LoF through the template: a rolled BS Attack. The enemy's shot still hits the thrower if it wins.
- Not opposed (both roll, each a Normal Roll): a CC Attack or a Comms Attack (no LoF), and a trooper with a Multispectral Visor of any level against Smoke (it draws LoF through). Eclipse is Reflective: an MSV trooper is opposed by it.
- A Direct Template doesn't roll: it hits, and the Smoke is a Normal Roll.
- Picking a Smoke or Eclipse weapon splits the range. This is the calculator's default, not a game rule: these weapons have no target trooper, so by default they use their best range band. The thrower's side goes to it, the other trooper keeps the distance it had. Smoke and Eclipse Grenades go to 0–8" (Alex, 2026-12-09); Smoke and Eclipse Grenade Launchers (0 MOD to 24") go to 16–24", the farthest band of their best MOD, even when picked at 0–8" or 8–16" (Alex, 2026-12-12).
  - Leaving the smoke weapon (for another weapon, Dodge, a new trooper) joins the range again at the other trooper's distance, unless the player had split it before picking it; then it stays split (Alex, 2026-12-09).
- A Dodge or a Reset against Smoke is a Normal Roll under the template, not opposed: each side rolls on its own, two Normal Rolls (Alex, 2026-11-23). A success shows as "Dodged" / "Reset passed", like "Smoke placed". No ARO leaves the throw alone.
- Not modelled: Speculative Attack (Long Skill, −6, no LoF needed), a Smoke throw against several attackers, the zone it leaves for later orders (that is the Smoke chip). Disco Baller is not offered: it is a Deployable, a Normal Roll that places its Eclipse template in the Conclusion, not a Face to Face Roll.

## Forward Observer
Read from the wiki (Forward Observer, Targeted State, BS Weapon (WIP); N5 FAQ on Skills with the BS Attack Label) by Brandon; Alex confirmed every ruling below on 2026-12-13. Code: `src/army/forwardObserver.js`, `src/army/weapons.js` (noSavingRoll), `src/rules/hit.js` (noSaveHit), `src/rules/smoke.js` (winState).
- A skill, not a weapon in the Army data: troopers with it get a Forward Observer weapon choice, built from the wiki's chart. B2, no PS, Range MODs 0 to 24", −3 to 48", −6 to 96" (Alex, 2026-12-13).
- A BS Attack with a BS Weapon (WIP): it rolls WIP with every BS Attack MOD (range, cover, Mimetism, Albedo, Smoke and White Noise, Fireteam +1 BS / +1 SD, BS Attack (−X), Surprise Attack, an enemy's Suppressive Fire within 24"; the +3 against a Targeted target too), capped at ±12 like any roll. It needs LoF: no Smoke zone, and No LoF limits the target's ARO as against any shot. B1 in ARO like any shot. A profile with no WIP can't make it (Alex, 2026-12-13). So:
  - BS Attack (+1B) makes it B3 in the Active Turn; BS Attack (+1SD) adds a Special Die (Alex, 2026-12-13).
  - Enhanced Reaction makes it B2 in ARO, as a BS Attack (Alex, 2026-12-13). That Enhanced Reaction is always B2 is Alex's ruling (Alex, 2026-12-04, under Supportware).
  - Assisted Fire applies: its Marksmanship ignores the target's cover MOD (Alex, 2026-12-13).
  - Against a Direct Template it is not Face to Face: each side rolls on its own, and Targeted is the observer's own success (Alex, 2026-12-13).
  - Smoke thrown against it is Face to Face, as against any shot that needs LoF (Alex, 2026-12-13).
- No Saving Roll: a hit is Targeted. The results show Targeted in place of wounds, with the chance of winning the roll. No Immunity stops it (none is to Targeted, and Immunity (ARM) / (BTS) have no save to change). A Critical only wins (Alex, 2026-12-13).
- Face to Face like a shot: against an attack, or the Dodge that evades it. A Reset doesn't evade it (Alex, 2026-12-13).
- The skill has no bracketed value in the Army data; the data pipeline stops if one appears (`src/rules/validateArmy.js`).
- Never the default weapon while there is another (Alex, 2026-12-13).
- Classic has no Forward Observer button: "Modify in Classic" keeps its roll, a win with no Saving Roll and no wounds, like an attack the target is immune to; a saved Classic roll names it "no Saving Roll", with no PS (Alex, 2026-12-13).
- Not modelled: what Targeted does to later orders (that is the Targeted chip).

## Comms Attacks
Alex, 2026-10-20: Comms Attacks are opposed by Reset; the Jammer's success causes Isolated, after a BTS save. The rest from the wiki (Comms Attack label, Reset, Firewall, Mimetism, Nanoscreen). Code: `src/army/weapons.js` (isCommsAttack, needsLof, inZoneOfControl, isolates), `src/rules/modifiers.js` (evades, firewallMod).
- The Jammer is a weapon choice: BS Weapon (WIP), so it rolls WIP with the BS MODs (Fireteam +1 BS and +1 SD included). It reaches the user's Zone of Control (8", the first band) with no Range MOD; beyond that it is out of range. Picking it moves the range to 0–8".
- Reset (a button against a Comms Attack): a WIP roll, Face to Face against the Comms Attack, causing no saves. The attacker's BS Attack (−X) and Surprise Attack go on it. No Fireteam bonus.
- Dodge can't evade a Comms Attack: it isn't rolled and the attack is a Normal Roll. Reset evades nothing else: against a shot it isn't rolled. Shooting back at the Jammer user is a Face to Face Roll as usual.
- Every pairing is one of three shapes (Alex, 2026-11-23; `src/rules/opposed.js`, `src/state/rollShape.test.mjs`):
  - A Face to Face Roll: both roll and one roll affects the other (two attacks, or an attack and the Dodge or Reset that evades it).
  - Two rolls, each on its own (not face to face): both roll and neither affects the other. A Direct Template against an attack; Smoke against a roll it doesn't oppose (an MSV, a CC or Comms Attack, a Dodge or a Reset); two evasions (Dodge or Reset against Dodge or Reset: nobody attacks; Alex, 2026-11-24).
  - One roll alone: the other side rolls nothing (No ARO, a Dodge against a Comms Attack, a Reset against anything but a Comms Attack or Smoke), or a Direct Template against a Dodge (only the Dodge rolls).
- No LoF: Mimetism, Albedo, Smoke and White Noise don't touch it. Partial Cover and Nanoscreen do nothing against a Comms Attack (neither the −3 nor the +3 save).
- Firewall is its cover: −X to the attacker (Hacking Device "UPGRADE: Firewall (−3)", "Firewall −6", TinBot: Firewall (−3) / (−6); the best one counts) and +3 to the target's saves.
- A failed save is Isolated, not a wound: the results show Isolated.
- Immunities don't work against Comms Attacks, except an Immunity to a State: Immunity (Isolated) leaves the Jammer without effect, and so does Warhorse, which makes its user immune to Isolated (Alex, 2026-10-20); Immunity (IMM-B) would stop an Immobilized one (Alex, 2026-10-20). Immunity (BTS), (Enhanced), (Critical), (AP)… do nothing against them.
- The Jammer is never the default weapon.
- Not modelled: the Technical Weapons (Tohaa PT: Endgame, Eraser, Mirrorball), the Cybermine (a Deployable). A State's MOD to Reset (Isolated's −9...) is the Hacked chip (Hacking Programs).

## Hacking Programs
Alex, 2026-10-22; the rest from the wiki (Hacking, Hacking Device, Hacking Programs Chart, Firewall, ECM, Zero Pain). Code: `src/army/hacking.js` (the chart, devices, upgrades, targets), `src/rules/modifiers.js` (firewallOf, ecmHackerMod, programSvMods, reaches).
- Programs rolled: Carbonite, Oblivion, Spotlight, Total Control (Hacking Device, Hacking Device Plus), Trinity (Killer Hacking Device), each a weapon choice. Extra programs come from an UPGRADE on the device ("UPGRADE: Trinity", "UPGRADES: Carbonite, Firewall (−3)") or are listed on the Hacker skill ("Hacker (Carbonite, Spotlight)"). Supportware (Fairy Dust, Assisted Fire, Enhanced Reaction, Controlled Jump), Cybermask and White Noise roll nothing face to face: not offered as programs (Supportware below).
- A program is a Comms Attack: a WIP roll with its Attack MOD (Trinity +3), Burst in the Active Turn, B1 in ARO (Total Reaction and Neurocinetics are for BS Attacks). BTS save against its PS: DA two saves (Carbonite, Total Control), AP halves BTS (Oblivion, Spotlight), a Critical adds one.
- Results: Carbonite Immobilized-B, Oblivion Isolated, Spotlight Targeted, Total Control Possessed (one State, like the Jammer); Trinity a Wound per failed save. Immunity (IMM-B) stops Carbonite, Immunity (Isolated) or Warhorse Oblivion, Immunity (POS) Total Control.
- Upgrade MODs, on one program ("Trinity (AP)") or on every program (a device's "+1B", "PS=6", "UPGRADE: SR-1"): +1B, +1SD, PS=X, AP, SR−X (−X to the target's Saving Rolls), (−X) (a MOD to the opponent's Face to Face Roll).
- Range: the Hacking Area (ZoC plus Repeaters). A program never takes a Range MOD and is never out of range; picking one doesn't move the range (Alex).
- No Fireteam bonus and no BS Attack skill on a program: it is no BS Attack (Alex). The opponent's BS Attack (−X) doesn't touch it either; its Surprise Attack does.
- No LoF: Mimetism, Albedo, cover, Smoke and White Noise don't touch it.
- Targets: Carbonite and Oblivion need a TAG, HI, REM, VH or a Hacker; Total Control a TAG; Trinity a Hacker; Spotlight anyone. Against anything else the program stays in the list but isn't rolled ("can't target this trooper"), so the other side's roll is a Normal Roll (Alex). No trooper in the Army data has Non-Hackable.
- Face to Face (Alex): a program against a shot or against another program is opposed; against Reset or Zero Pain opposed; against a Dodge not (the Dodge isn't rolled, the program is a Normal Roll). Reset or Zero Pain against a shot isn't rolled.
- Zero Pain (Hacker skill or UPGRADE): a better Reset, two WIP rolls in either turn, −3 to the Comms Attack. Shown, like Reset, only against a Comms Attack.
- Firewall against a Comms Attack (the Jammer too): the target's Cover chip gives way to one Firewall chip, −3 or −6 (Alex). It starts on the trooper's own Firewall (Hacking Device or Hacker UPGRADE, TinBot), off without one. The player can pick the other value (only one Firewall counts, the player picks) but can't switch off a Firewall of the trooper's own (Alex). It also gives +3 to the Saving Roll.
- ECM: Hacker (−X): −X to a Hacking Program against its owner, on top of Firewall. Not against the Jammer (not a Hacker's program).
- Situation chips that follow the side's pick (Alex, 2026-10-22):
  - Targeted: the side is in Targeted State (Alex; wiki, Targeted State). A BS Attack or Comms Attack against it gets +3, its own Reset −3 (Zero Pain is a program, not a Reset roll). Not a CC Attack (the State names BS Attacks, Comms Attacks and Discover) nor a Direct Template (no roll). The chip shows while the other side shoots or hacks, or the side Resets.
  - Hacked (−3, −6, −9, −12): on a Reset (Zero Pain too), the MODs the States earlier programs left it in put on it, as one total, so the chip doesn't name them: Oblivion's Isolated −9 and Carbonite's Immobilized-B −3 make −12 together (Alex, 2026-10-22). Targeted's −3 is the Targeted chip.
  - IMM-A (−6): on a Dodge, the trooper is Immobilized-A.
  - All are MODs: they count toward the ±12 cap.
- Not modelled: Repeaters' reach is assumed, a Possessed TAG's Total Control back to Normal.

## Supportware
From the wiki (Assisted Fire, Enhanced Reaction, Supportware, Hacking Device). Code: `src/rules/supportware.js`, `src/army/hacking.js` (runsSupportware).
- EVO Hacking Device programs, No Roll. Their target is a REM of the hacker's Army List, so a REM gets the chips only when its army list (the faction it is picked in) fields an EVO Hacking Device: not Ariadna and its sectorials, Tohaa, NA2 or Kosmoflot.
- One Supportware per trooper at a time: the side holds one, and turning on the other replaces it.
- Assisted Fire: the REM gains Marksmanship (both turns): it ignores the −3 from cover and Nanoscreen, and Albedo and White Noise now work against it. Chip only while it makes a BS Attack (not a Direct Template: no roll), and not for a REM with Marksmanship of its own.
- Enhanced Reaction: the REM's BS Attack is always B2 in ARO, whatever the weapon's Burst: a B1 Missile Launcher rolls two dice too (Alex, 2026-12-04). Chip only on the reactive side while that changes the roll: not with Total Reaction or Neurocinetics on a B2+ weapon (full Burst already), a Dodge or a CC Attack.
- Not modelled: Fairy Dust (Firewall (−3) against Comms Attacks: the Firewall chip already offers −3), Controlled Jump (Combat Jump only).

## Close combat
Checked against the wiki (Close Combat, CC Attack, Martial Arts, Natural Born Warrior, Weapon Chart). Code: `src/rules/closeCombat.js`.
- Picking a CC weapon (in the weapon list with the others; a CC Mode is a mode of its weapon: Vorpal, Kobra Pistol) makes that side a CC Attack: it rolls CC against the other side's Face to Face Roll. The other side may answer in CC, Dodge, or shoot (it isn't Engaged yet when the attacker charges in; Alex, 2026-10-19).
- A CC Attack has no range band: the side's range does nothing to it, the other side's still works. Both in CC: the range plays no part.
- None of the shooting MODs touch a CC Attack: no range, cover (−3 or the +3 save), Nanoscreen, Mimetism, Albedo, Smoke or White Noise, no Fireteam bonus. A shot at a trooper who is CC attacking still takes all of them.
- CC weapons are B1 with the loadout's PS (`CC Weapon (PS=6)`). PARA CC Weapon: the target rolls PH−6 (no PS). D-Charges (CC Mode) are Improvised: −6 to the user. Chest Mine (CC Mode): +3.
- A CC weapon's bracketed negative MOD (PARA CC Weapon (−6), Monofilament CC Weapon (−3)) goes on the opponent's Face to Face Roll.
- Burst: in ARO a CC Attack is one die; loadout and CC Attack (+1B) count only in the Active Turn.
- Allies in contact (chip): +1 B per ally (trooper or Peripheral) in Silhouette contact with the target, in both turns. At most 4 models touch a 25 mm base and 6 a 40 mm or larger one, the attacker included, so 3 or 5 allies. No base sizes in the Army data: S1–S2 count as 25 mm, S3+ as 40 mm or larger. B caps at 6.
- Picking a CC weapon moves the range to 0–8": a shot at a trooper charging into CC almost always comes from there (Alex, 2026-10-19).
- A shot with BS Attack (−X) at a trooper charging in: the −X applies to its CC roll (it's a Face to Face Roll). Natural Born Warrior doesn't stop it: it needs the user to be the target of a CC Attack (Alex, 2026-10-19).
- Martial Arts (not cumulative; both turns; the opponent's −3 applies to whatever it rolls, a Dodge or a shot included):
  L1 −3 to the opponent · L2 +3 / −3 · L3 +3 / −3, +1 SD · L4 +3 / −3, +1 B · L5 +3 / −3, +1 B, +1 SD.
- CC Attack (+X / −X / +1B / AP / Shock / Continuous Damage): like BS Attack, for CC Attacks. Antimaterial only matters against scenery.
- BS Attack (−X) is for shots only; it does nothing while the trooper CC attacks.
- Surprise Attack applies to a CC Attack too.
- Berserk (chip, active side, troopers with the skill): a Long Skill, Move (both MOV values) + CC Attack, so Active Turn only. Berserk (+X) adds +X to the CC Attack; +1 SD still applies. Plain Berserk changes nothing on the roll. The chip shows only while a CC weapon is picked; picking a gun or Dodge drops it. N5 has no "opponent makes a Normal Roll" rule.
- Natural Born Warrior: the target of a CC Attack that answers with a CC Attack ignores every negative MOD the attacker imposes (Martial Arts, Surprise Attack, CC Attack (−X), the weapon's (−X)). Not when it Dodges or shoots.
- Sixth Sense's Dodge ignores the Martial Arts −3 like any other negative MOD.

## Fireteams
- Bonuses (cumulative, by purity): 2 = BS Attack +1 SD, 3 = +1 Dodge MOD, 4 = +1 BS, 5 = Sixth Sense.
  - The +1 SD is a BS Attack's: a Direct Template gets none, and How the dice were built shows no Fireteam SD line for it, cancelled or not (Alex, 2026-10-23).
- Who can join, from every army's fireteam chart (vanilla and sectorial; the picker's vanilla grouping is only for browsing, not a restriction). Each unit gets the most generous team it reaches anywhere.
- Team sizes: Core 5 (or the army's own cap, e.g. "Core have a maximum of 4 members"), Haris 3, Duo 2. A type only counts if the army may field it (vanilla armies have no Core).
- Purity: the largest group of one unit in the team. Members that count as that unit join it: a counts-as comment names another entry ("(Orc, Helot)") or a label several entries share ("(Steel Phalanx)", "(Undertow)"). A trooper that isn't the team's unit fills a slot without adding to it: 4 Fusiliers + 1 Bolt is purity 4. Below 2 there is no bonus, so no fireteam.
- Two differently named entries of one Army unit (Scarface, Cordelia Turner) are different units for purity.
- FTO entries ("BLADE FTO", comment "FTO …") apply only to the unit's FTO loadouts: Yan Huo FTO can join, plain Yan Huo can't.
- Wildcards join their army's other teams as an extra member, counting only as what their comment names.
- The app shows the Fireteam chip only when the limit is 2+, with sizes up to it, and only while the side's pick gets a bonus from it: a rolled BS Attack or a Dodge. Not a Hacking Program or Reset (WIP rolls, no Fireteam bonus; Alex, 2026-10-22), a CC Attack, a Direct Template or No ARO. A kept size above a new trooper's limit drops to it.

## Team-Ops (ITS Season 18 Extra)
- Each Team-Ops trooper picks one option from its unit's Team-Ops Chart (Team-Ops chip) and, after Request TacBall, may hold one TacBall item (TacBall chip). Both charts come from the Army data (`unit.upgrades`).
- A stat item changes the profile (shown in How the dice were built, e.g. "BS (Team-Ops: BS+1)"); a skill or piece of equipment joins the trooper's traits; a weapon joins its weapon list. MOV changes do nothing here.
- Dropping a pick that gave the weapon in use goes back to the default weapon.
- Fireteam: Team-Ops troopers are in no army's chart but may form a Haris together, so the Fireteam chip offers 2 or 3.
- Spec-Ops charts and the SpecBall are not applied (Spec-Ops are not allowed in ITS 18).

## Wounds and states
- VITA or STR *n*: wounds 1 … n−1, then Unconscious, then Dead.
- Remote Presence adds a second Unconscious (Unconscious ×2) before Dead.
- NWI and Dogged rename the Unconscious step; those troopers keep fighting.
- Only Unconscious (first) and Dead take a trooper out of the fight.
- Shock: a 1 VITA target goes straight to Dead (no Unconscious, NWI or Dogged). STR, VITA 2+ and Shock-immune troopers are immune.
- Weapons that cause a State instead of wounds show one result, that State, for one failed save or more:
  - Stunned: Stun Ammunition (Flash Pulse, Stun Pistol). Immunity never stops it (Non-Lethal and State: Stunned always apply); with Immunity (BTS) the hit is Normal Ammunition, one save per hit.
  - Isolated: Jammer. Immunity (Isolated) and Warhorse stop it.
  - Immobilized-A: PARA Ammunition (Adhesive Launcher Rifle, Riotstoppers, PARA CC Weapon). The target saves on PH−6, PS 0; a SR−X MOD (BS Attack (SR−1)) lowers that roll, not below 0.
  - Dead: the State: Dead Trait (Monofilament CC Weapon, Vorpal CC Weapon in both modes). VITA 2+, STR, NWI, Dogged and Remote Presence don't change it (Alex, 2026-12-18). Its headline is "% Dead", as for the other States (Alex, 2026-12-18). Classic doesn't read it: it has no weapons to read the Trait from, as for Shock (Alex, 2026-12-18). Immunity (ARM) / (Enhanced) ignores the Trait: wounds as usual (wiki, Immunity, example 2).
  - Cybermines (Stunned, or Immobilized-B for hackable troopers) are Deployables, which the app doesn't offer.

## Classic
The Classic screen: the player types each side's final numbers. Code: `src/state/classicView.js`.
- Not opposed (two chips that work as tabs, Face to face and Not opposed, in a row of their own above both sides; Alex 2026-12-03): Not opposed selected, there is no Face to Face Roll; each side makes its own Normal Roll, as for Smoke against a Dodge or two Dodges in the Matchup. A Dodge rolled that way shows "Dodged" in place of wounds; the results and the saved roll give each side's own chance.
- Smoke is the same as a Dodge (Alex, 2026-12-03): Classic has no Smoke button, so a Smoke or Eclipse throw shows as a Dodge for that player, whether it comes from "Modify in Classic", a link or a saved roll. Not opposed is set from whether the Matchup's roll really was two rolls: Smoke against a Direct Template is (a Dodge alone would not be), so Classic rolls the same dice. A saved roll keeps its Smoke; loaded, it is still the same saved roll.
- A Dodge shows as "Dodged" only when it is really rolled on its own (both sides roll, Not opposed on); against a side that rolls nothing it is one roll, and its win is never a wound.
- An ammunition that causes no Saving Rolls (a Dodge) shows no PS or ARM.
- The fixed value die (AC2) only opposes the active roll in a Face to Face Roll, so its chip hides while Not opposed is on (Alex, 2026-12-03); the choice is kept for when it comes back.
- A Dodge against a Direct Template rolls alone and succeeds when nobody wins: the saved roll gives it the chance the headline shows (Alex, 2026-12-03), in Classic and in the Matchup.

## Not modelled yet
- ⋯ More situations: Low Visibility Zone, other Poor Visibility Zones (not Smoke / White Noise), Saturation Zone, Engaged (need rulings). Prone changes nothing to the roll.
- Biometric Visor (ignores Surprise Attack from Impersonation / Holoecho attackers).
- IMM-B, Isolated and Possession immunities change nothing here (States only).
- Spec-Ops upgrades and SpecBall.
- Close combat: Guard, Protheion, Coup de Grâce, a Chest Mine hitting every enemy in contact.
