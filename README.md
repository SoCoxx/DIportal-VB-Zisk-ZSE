<img width="973" height="881" alt="image" src="https://github.com/user-attachments/assets/790eccb3-5a12-4a15-88f6-073598587e59" />

## 🇸🇰 Slovensky

Skript na výpočet **výnosu z prebytkov FVE** (dodávka do siete), **čerpania z virtuálnej
batérie** (odber zo siete) a **poplatkov, ktoré treba zaplatiť** z portálu **diportal.sk**. Vloží sa do konzoly prehliadača (F12) na prihlásenej stránke
`https://www.diportal.sk/portal/` pre Virtuálnu batériu Flexi od ZSE.

Čo robí:
1. **Overí prihlásenie** a získa **CSRF token** (`/api/security/checkUser`).
2. **Zistí obchodného partnera** a zdroj dát (`/api/commons/getUser`).
3. **Načíta odberné miesta** (`/api/delivery-points-list/loadDeliveryPoints`) —
   nič nie je natvrdo, OM sa vyberie automaticky (uprednostní typ SUPPLY, alebo
   podľa `CONFIG.eic`).
4. Po 7-dňových blokoch **stiahne 15-min intervalové dáta** dvoch profilov od `CONFIG.from`
   po dnes (`/api/interval-data/getProfileData`): `PS_MINUS` (Činná dodávka) a `PS_PLUS`
   (Činná odber). Každý profil hľadá zvlášť, lebo môžu byť na rôznych OM (napr. OMV = výroba,
   OMS = spotreba); dá sa pripnúť cez `CONFIG.eic` / `CONFIG.importEic`. Pri OM bez dát vypíše
   roly, ktoré ponúka.
5. **Dodávku ocení** po 15-min intervaloch (kWh = kW ÷ 4) podľa pásmovej tarify Flexi — to je kredit:
   - Pracovný deň: Pásmo 1 (00–10 h), Pásmo 2 (10–18 h), Pásmo 3 (18–24 h)
   - Víkend/sviatok: Pásmo 4 (celý deň) — sviatky vrátane pohyblivej Veľkej noci
6. **Odber ocení** jednou cenou silovej elektriny (`buyPrice`, sadzba DD2 je jednopásmová).
   Odber za celé mesiace berie z **odpočtov elektromera** (`/api/register-data/getDevicesForDeliveryPoint`
   → `getData` pre každý elektromer v období, register `CINNY_ODBER_1T`, resp. VT + NT) — sú už
   zrátané po mesiacoch, takže stačí pár volaní. 15-min dáta odberu sťahuje len za dni bez
   odpočtu (aktuálny mesiac). Dodávka ide vždy z 15-min dát, lebo register nerozlíši pásma P1–P4.
   Ak odpočty zlyhajú, alebo pri `CONFIG.useRegisters: false`, ide aj odber z 15-min dát.
7. **Zaráta poplatky** (s DPH): mesačné platby (istič podľa
   sadzby D3 Aktiv, platba za dodávku, poplatok za VB — pomerne pri neúplnom mesiaci) a sieťové
   poplatky za každú odobratú kWh (distribúcia, straty, TPS, TSS, NJF).
8. **Vyúčtuje kredit ročne**: Flexi je výkup — kredit sú peniaze a čo z neho po ročnom vyúčtovaní
   zostane, ZSE vyplatí ako preplatok. Výsledok je preto `náklady − kredit` (energia + mesačné
   platby + sieťové poplatky) bez ohľadu na to, či ZSE kredit započíta len proti silovej
   elektrine, alebo proti celej faktúre. Od toho závisí len to, **kedy sa kredit minie** — skript
   vypíše mesiac pre obe možnosti.
9. Vypíše tabuľky **po pásmach, po mesiacoch** (s priebežným zostatkom kreditu po všetkých
   nákladoch) **a po dňoch**, náklady, kredit, **minuté z batérie** a **SPOLU ZAPLATIŤ**, alebo
   **PREPLATOK (ZSE vyplatí)**. Stĺpce `portal_*_kWh` sú kontrolné súčty z portálu.

Nastavenie hore v `CONFIG`: dátum od (`from` — začiatok fakturačného roka), OM (`eic`, `null` =
automaticky), ceny dodávky (`prices`), cena odberu (`buyPrice`), istič (`breakerA`, `phases`),
poplatky bez DPH (`fees`, vrátane `vbMonth` — mesačný poplatok za VB, 3 € s DPH) a DPH (`vat`).
Predvolené ceny sú z cenníkov ZSE (dodávka, od 1. 1. 2026) a ZSE Distribúcia (od 1. 7. 2026);
pri zmene cenníka ich treba prepísať.

## 🇬🇧 English

Script that computes **PV surplus (grid feed-in) revenue**, **what was drawn from the virtual
battery** (grid import) and **the fees still to be paid**, from the Slovak **diportal.sk** portal. Paste it into the browser console (F12) while logged in
at `https://www.diportal.sk/portal/` for Virtual battery Flexi by ZSE.

What it does:
1. **Verifies the session** and grabs the **CSRF token** (`/api/security/checkUser`).
2. **Discovers the business partner** and data source (`/api/commons/getUser`).
3. **Loads the delivery points** (`/api/delivery-points-list/loadDeliveryPoints`) —
   nothing is hardcoded; it auto-selects the meter (prefers SUPPLY type, or the one
   matching `CONFIG.eic`).
4. In 7-day chunks it **fetches 15-min interval data** for two profiles from `CONFIG.from` to
   today (`/api/interval-data/getProfileData`): `PS_MINUS` (grid export) and `PS_PLUS` (grid
   import). Each profile is looked up on its own, since they can sit on different meters (e.g.
   OMV = production, OMS = consumption); pin them with `CONFIG.eic` / `CONFIG.importEic`. For a
   meter without data it prints the roles the meter offers.
5. **Prices the export** per 15-min slot (kWh = kW ÷ 4) by the Flexi time-of-use band — this is the credit:
   - Weekday: Band 1 (00–10), Band 2 (10–18), Band 3 (18–24)
   - Weekend/holiday: Band 4 (whole day) — holidays include movable Easter dates
6. **Prices the import** at a single supply price (`buyPrice`; the DD2 rate is single-band).
   For whole months the import comes from the **meter register readings**
   (`/api/register-data/getDevicesForDeliveryPoint` → `getData` for every meter in the period,
   register `CINNY_ODBER_1T`, or VT + NT) — already summed per month, so a few requests suffice.
   Interval import data is fetched only for the days no reading covers (the current month). The
   export always uses interval data, since a register cannot tell the P1–P4 bands apart. If the
   readings fail, or with `CONFIG.useRegisters: false`, the import uses interval data too.
7. **Adds the fees** (VAT included): monthly charges (main breaker under
   the D3 Aktiv distribution rate, supply fee, VB fee — prorated for a partial month) and the grid
   fees on every imported kWh (distribution, losses, TPS, TSS, NJF).
8. **Settles the credit yearly**: Flexi is a buy-back — the credit is money, and whatever is left
   after the annual settlement ZSE pays out as an overpayment. The result is therefore
   `costs − credit` (energy + monthly charges + grid fees), whether ZSE nets the credit against
   the energy alone or against the whole bill. That choice only changes **when the credit runs
   out**, so the script prints the month for both.
9. Prints **per-band, per-month** (with the running credit balance after all costs) **and per-day**
   tables, the costs, the credit, **the amount drawn from the battery**, and **SPOLU ZAPLATIŤ**
   (total to pay) or **PREPLATOK (ZSE vyplatí)** (overpayment paid out). The `portal_*_kWh`
   columns are the portal's own daily totals, used as a cross-check.

Config at the top (`CONFIG`): start date (`from` — start of the billing year), meter (`eic`,
`null` = auto), export prices (`prices`), import price (`buyPrice`), main breaker (`breakerA`,
`phases`), fees excluding VAT (`fees`, including `vbMonth` — the monthly VB fee, 3 € incl. VAT; check your
invoice) and VAT (`vat`). Defaults come from the ZSE (supply, from 1 Jan 2026) and ZSE Distribúcia
(from 1 Jul 2026) price lists; update them when the price lists change.
