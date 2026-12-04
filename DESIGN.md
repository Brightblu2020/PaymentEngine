# BrightBlu Design Language

*A reusable brand & design-system guide for websites, apps, docs, decks, and print.*

Source of truth: `BRIGHTBLU - Brand-book (1).pdf` (28 pages). This document translates that book's visual language into practical, implementation-ready guidance. When in doubt, the brand book wins — this is its working reference, not a replacement.

---

## 1. Brand Essence & Personality

BrightBlu makes intelligent EV charging solutions — the "Jolt" product line (Jolt Home, Jolt Business) — engineered in Pune and manufactured in Goa, for the Indian EV market and beyond. The team is young, globally diverse, and made up entirely of EV owners. The mission, stated plainly in the brand book: design affordable, cutting-edge charging solutions **for the next one billion EV drivers.**

**Core taglines** (use verbatim):
- "Intelligent Charging Solutions for Electric Vehicles — at home, office and across town"
- "DESIGNED IN INDIA, POWERING THE WORLD."
- "Easy to install · Easy to use · Easy to maintain."

**Personality traits:**

| Trait | What it looks like |
|---|---|
| Confident, not corporate | Bold two-tone headlines, plain declarative statements ("The future is electric." "Say goodbye to range anxiety!") |
| Warm & human | Real people, real installs, real customers — not stock-photo sterility |
| Precise & engineered | Spec tables, certifications, IP ratings stated with exact numbers |
| Optimistic | Every page moves from a customer problem to a BrightBlu answer — never dwells on the problem |
| Proudly Indian, globally minded | "Designed in India, Powering the World" is the closing statement of the entire book |

**The five product pillars** (repeat these consistently across any BrightBlu collateral — they are the brand's core proof points):

| Pillar | Proof point |
|---|---|
| Reliable | 99%+ uptime, 24-hour support response |
| Durable | IP65-rated, built for Indian heat/dust/monsoon |
| Efficient | Dynamic Power Management — no fuse tripping, no connection upgrades |
| Painless | Easy to install, easy to use, easy to maintain |
| Crafted in India | Engineered in Pune, manufactured (ISO 9001:2015 & 14001:2015) in Goa |
| Cloud-based | Sleek hardware + intelligent software + app control from anywhere |

---

## 2. Logo & Mark

The master mark is a white **"B" glyph** inside a circular ring, the ring rendered in the signature blue→cyan gradient. On the cover and back page it sits on a white or deep-navy field; the wordmark **"BRIGHTBLU"** appears in bold navy (or white, on dark fields), set in the display face, always as one word, all caps.

**Clear space:** keep space around the mark equal to at least the radius of the ring on all sides. Never let text, photography, or other UI crowd the circle.

**Do:**
- Use the full lockup (ring mark + wordmark) in navigation, letterheads, and cover pages.
- Use the ring mark alone as a favicon, app icon, avatar, or loading indicator.
- Place the mark on white, near-black, or the deep-navy statement fields (`#101a45`).

**Don't:**
- Recolor the ring gradient (it is always blue→cyan, never inverted or single-color, except monochrome white-on-dark or navy-on-light for the flat/one-color lockup).
- Stretch, skew, or rotate the mark.
- Place the wordmark in any color other than navy or white.
- Drop the mark onto busy photography without a solid or gradient field behind it.

**Practical trick — the animated mark:** the site ships an animated `bb.gif` of the glowing ring on a near-black tile. To make it read as a transparent glow rather than a dark square, place it with `mix-blend-mode: screen` over dark or gradient backgrounds — this drops the near-black tile and leaves only the glowing gradient ring and white "B". This only works on dark/colored backgrounds; on white backgrounds use the flat SVG/PNG lockup instead.

```css
.bb-logo-glow {
  mix-blend-mode: screen; /* use only on dark or gradient backgrounds */
}
```

---

## 3. Color

### Palette

| Token | Hex | Role |
|---|---|---|
| Navy (primary ink) | `#1b2a6c` | Headings, body-strong text, card strokes, primary dark surface |
| Deep Navy | `#101a45` | Full-bleed statement/divider fields, footers, hero backdrops |
| Electric Blue | `#2160e6` | Primary accent — links, primary buttons, gradient start |
| Bright Blue | `#3f7bff` | Hover/lighter blue accent, secondary UI accents |
| Cyan | `#12c4e6` | Energy accent — glows, gradient end, logo ring terminus |
| Crimson / Pink | `#e5205f` | High-energy accent — section bars, CTA bands, bold highlight words. **Sparingly.** |
| Mint | `#9fd8c7` | Soft secondary accent — callout chips, subtle highlight blocks |
| White | `#ffffff` | Primary light surface, text-on-dark |
| Ink / near-black | `#0e1220` (suggested) | Long-form body copy on white where pure navy is too saturated |

**Suggested neutral/gray scale** (not in the brand book verbatim, but needed for real UI — derive from navy so grays feel "on-brand" rather than generic):

| Token | Hex (approx.) | Use |
|---|---|---|
| `--bb-gray-50` | `#f5f7fb` | Page background, card fill |
| `--bb-gray-100` | `#e8ecf5` | Dividers, table zebra stripes |
| `--bb-gray-300` | `#c3cade` | Disabled borders |
| `--bb-gray-500` | `#7d87a8` | Secondary/muted text |
| `--bb-gray-700` | `#3d4666` | Body text on light backgrounds |
| `--bb-gray-900` | `#101a45` | = Deep Navy, reused as the darkest neutral |

### Signature gradient

The logo ring and hero treatments use a consistent 135° blue→cyan sweep:

```css
background: linear-gradient(135deg, #2160e6 0%, #12c4e6 100%);
```

The brand book also uses a **flat, vivid royal-blue full-bleed field** (deep navy, `#101a45`–`#1b2a6c` range) for statement/divider pages — no gradient, no photography, just bold white type and generous negative space. Treat these as two distinct, both-canonical color moves: the **gradient** for the logo/hero/energy moments, and the **flat deep-navy field** for confident, quiet statement pages.

### Do / Don't

**Do:**
- Use navy as the primary text and structural color — it should dominate any layout.
- Use electric blue for anything interactive: links, buttons, focus states.
- Use cyan for glow, energy, and gradient endpoints — never as a body-text color (fails contrast on white).
- Use crimson as a **precision accent**: one vertical bar, one CTA band, one bolded word or card header per screen/section — not as a fill for large areas or repeated buttons.
- Use mint for soft secondary callouts that need to feel calm, not urgent.

**Don't:**
- Don't use crimson as a body-copy or large-background color — it's a spotlight, not a workhorse.
- Don't set body text in cyan or mint — both are accent-only, insufficient contrast for reading.
- Don't mix the gradient and a flat crimson field in the same component (they compete).
- Don't tint the navy toward pure black or pure blue — it has a distinct desaturated-royal character; keep it as specified.

---

## 4. Typography

The brand book itself uses a rounded, friendly **geometric display face** (bold, tight letter-spacing, slightly rounded terminals — think Century Gothic/Poppins family) paired with a clean, humanist **sans body face**. The exact production faces used in the brand book may be proprietary/licensed; for web and product work, use these approved, free, self-hostable stand-ins:

| Role | Face | Weight | Notes |
|---|---|---|---|
| Display / Headings | **Poppins** | 600 (Semibold) / 700 (Bold) | Slight negative letter-spacing (`-0.01em` to `-0.02em`) at large sizes |
| Body | **Inter** | 400 (Regular) / 500 (Medium) | Default text face for paragraphs, UI labels, tables |
| All-caps labels | Poppins 600/700, uppercase | | Works well set directly on color fields (crimson bands, navy fields) — this is a recurring brand-book move |

```css
:root {
  --bb-font-display: "Poppins", "Segoe UI", system-ui, sans-serif;
  --bb-font-body: "Inter", "Segoe UI", system-ui, sans-serif;
}
```

**Hierarchy pattern seen throughout the brand book — the "two-tone heading":** a headline is frequently set in two lines or two clauses, one **bold navy**, the other **lighter-weight navy** (same color, different weight), e.g.:

> **THE FUTURE IS ELECTRIC**
> BUT IT'S NOT WITHOUT CHALLENGES. *(lighter weight)*

Reproduce this pattern for any page hero or section intro: lead statement in Poppins 700, follow-on clause in Poppins 500/600, same color family, larger type first.

**Suggested scale:**

| Level | Size (desktop) | Weight | Face |
|---|---|---|---|
| Display / Hero H1 | 40–56px | 700 | Poppins |
| Section H2 | 28–34px | 600–700 | Poppins |
| Card / component H3 | 18–22px | 600 | Poppins |
| Body | 16–18px | 400 | Inter |
| Small / caption | 13–14px | 500 | Inter |
| All-caps label/eyebrow | 12–14px | 600–700, tracked +0.04em | Poppins |

---

## 5. Motifs & Visual Language

These are the recurring visual signatures found across the brand book — reuse them as recognizable "brand fingerprints," not just page-specific decoration.

1. **Triple chevron / arrow motif.** Three triangular chevrons in a row, pink → navy → mint/cyan, pointing right — used on the cover as a piece of pure brand graphic (no other meaning attached). Use as a standalone decorative element on covers, section breaks, or loading/progress motifs. Keep the exact three-color sequence and left-to-right order.
2. **Crimson vertical bar.** A solid pink/crimson rectangle placed to the left of a section title (e.g., "Home / Charging Solutions", "The BRIGHTBLU Story"). This is the book's signature way of marking a new section without a full color field. Reuse as a `border-left` accent on section headers.
3. **Rounded, outline-stroke cards.** Feature call-outs use rounded rectangle cards with a **navy stroke border** (not filled), a bold crimson mini-headline, and navy body copy — clean, airy, not boxed-in with heavy fills.
4. **Flat deep-navy statement fields.** Full-bleed navy pages carrying only bold white headline type — used for section dividers ("TRUSTED BY THE BEST", "THE BRIGHTBLU SOLUTION") and for the closing brand statement. Extremely high confidence, extremely low ornamentation.
5. **Product glow.** Product photography (the charger unit) is often cropped bleeding off the edge of the frame with a soft **cyan outline glow** tracing its silhouette — this is the tactile expression of the "energy/electric" idea without literal lightning bolts.
6. **Spec-table precision.** Technical/spec pages use a navy header bar (bold white caps title) over a clean table with pale-lavender section-header rows (`INPUT PARAMETERS`, `OUTPUT PARAMETERS`, `MECHANICAL`, etc.) — label left, value right, generous row height. This is the brand's way of being confident and precise at the same time as being warm elsewhere.
7. **Icon + caption feature grids.** Two-column grids of white line icons + short caption on navy fields (spec highlight pages) — simple, universally legible pictograms, not illustrative icons.

### Imagery style

Source and commission imagery consistently with what's in the brand book:

- **Lifestyle photography:** real, warm, aspirational — Indian EV owners at home/office/driveway, natural light, candid interaction with the vehicle and charger, never stock-photo staged. Diverse settings (home garage, office basement, resort, roadside fleet stop).
- **Product hero shots:** the charger unit shot clean against a soft-colored wall (terracotta/orange, warm gray) or neutral backdrop, often paired with a person for scale/context rather than isolated on pure white.
- **Aerial/infrastructure shots:** used once, for scale/ambition context (India's road network) — sparing use, only for big-picture "why this matters" moments.
- **Team/company photography:** candid, branded polo/shirt, warm and approachable — not corporate headshot style except for founder/investor bios, which use simple, well-lit portrait crops.
- **App screenshots:** shown in-hand (phone held by a real hand, natural light) rather than isolated device mockups — reinforces "real product, real use."

**Avoid:** generic tech stock photography (glowing circuit boards, disembodied hands touching holograms, abstract "innovation" imagery). BrightBlu's photography is always grounded in a real person, a real charger, a real place.

---

## 6. Layout Principles

- **Generous whitespace.** Content pages are never crowded — one idea per page/section, plenty of margin.
- **Left-aligned type, numbered progression.** Long-form pages (brand book, decks) carry a small page/section number top-left — reuse this for multi-step flows, docs, or onboarding.
- **Full-bleed photography, contained type.** Images run edge-to-edge; text sits in a comfortably margined column above/below/beside it — never overlaid directly on busy photo detail without a scrim or color field.
- **Alternate rhythm.** The book alternates white content pages with full-bleed navy statement pages roughly every 3–5 pages — use this rhythm in decks/docs to reset attention.
- **Two-tone headline, then plain body.** Every section opens with a bold/light two-tone headline, followed by short, plain-spoken paragraphs (2–4 sentences), often ending in one bolded punch line.
- **Cards over boxes.** When grouping features, prefer outline-stroke rounded cards with a colored micro-headline over heavy filled boxes.

---

## 7. Components

### Buttons

| Variant | Background | Text | Border | Use |
|---|---|---|---|---|
| Primary | Electric Blue `#2160e6` (or the gradient on hero/dark sections) | White | none | Main CTA — "Get a Quote", "Sign In" |
| Primary (on gradient hero) | White | Navy `#1b2a6c` | none | CTA sitting directly on a blue→cyan gradient background |
| Outline / Minimal | Transparent | Navy or Electric Blue | 1.5px Navy or Blue | Secondary actions, "Learn more" |
| Text link | Transparent | Electric Blue, underline on hover | none | Inline links |

```css
.bb-btn-primary {
  background: var(--bb-electric-blue);
  color: #fff;
  border-radius: 8px;
  font-family: var(--bb-font-display);
  font-weight: 600;
  padding: 12px 24px;
}
.bb-btn-outline {
  background: transparent;
  color: var(--bb-navy);
  border: 1.5px solid var(--bb-navy);
  border-radius: 8px;
}
```

### Cards / link cards

- Rounded corners (12–16px radius), soft shadow (`0 4px 20px rgba(16,26,69,0.08)`), white or `--bb-gray-50` fill.
- 1px neutral border by default; on hover, border shifts to Electric Blue and the card lifts slightly (`translateY(-2px)`).
- Optional colored top or left edge accent (2–4px) in crimson, blue, or cyan to mark category/status — mirrors the brand book's vertical bar and card-stroke motifs.

```css
.bb-card {
  border-radius: 14px;
  border: 1px solid var(--bb-gray-100);
  box-shadow: 0 4px 20px rgba(16, 26, 69, 0.08);
  transition: transform .15s ease, border-color .15s ease;
}
.bb-card:hover {
  transform: translateY(-2px);
  border-color: var(--bb-electric-blue);
}
```

### Section bar (the brand's signature accent)

```css
.bb-section-bar { border-left: 6px solid var(--bb-crimson); padding-left: 20px; }
```

### Badges

- Small, pill-shaped, all-caps or sentence case, 12–13px Poppins 600.
- Solid crimson-on-white or navy-on-white for status/highlight badges ("NEW", "99% UPTIME").
- Outline mint or outline blue for calmer/secondary badges.

### Statement / divider block

Full-bleed deep-navy (`#101a45`) block, bold white headline (Poppins 700, all caps or sentence case), optional pipe-separated caption line beneath — reuse for section breaks in docs/decks:

```
DESIGNED IN INDIA, POWERING THE WORLD.

EASY TO INSTALL | EASY TO USE | EASY TO MAINTAIN
```

---

## 8. Voice & Tone

Confident, friendly, benefit-led, plain-spoken. Lead with the customer's win, not the feature spec. Short, punchy statements. Use "we/you" — BrightBlu is talking directly to the reader, not describing itself in the third person.

| Do | Don't |
|---|---|
| "Say goodbye to range anxiety!" | "Our product mitigates range-related consumer anxiety through enhanced charging infrastructure." |
| "Charge efficiently, extend your battery life, and avoid paying for extra incoming grid energy." | "The system supports configurable current limiting functionality for optimized power draw." |
| "Putting control at your fingertips, with our JOLT Control App." | "The JOLT Control App provides users with remote management capabilities." |
| "That's where we come in." | "BrightBlu is positioned to address this market gap." |

**Rules of thumb:**
- Open with the problem in one plain sentence, resolve it in the next.
- Prefer verbs over nouns ("charge," "connect," "control," "save") over noun-heavy jargon ("charging solutions provisioning").
- Bold the specific, provable claim (99% uptime, IP65, 24-hour response) — don't bury numbers in prose.
- Short sentences win. If a sentence needs a semicolon, split it.
- All-caps is for short labels and section titles only — never for body paragraphs.

---

## 9. Ready-to-Use Tokens & Checklist

### CSS custom properties

```css
:root {
  /* Core palette */
  --bb-navy: #1b2a6c;
  --bb-navy-deep: #101a45;
  --bb-blue: #2160e6;
  --bb-blue-bright: #3f7bff;
  --bb-cyan: #12c4e6;
  --bb-crimson: #e5205f;
  --bb-mint: #9fd8c7;
  --bb-white: #ffffff;
  --bb-ink: #0e1220;

  /* Neutral scale (derived from navy) */
  --bb-gray-50: #f5f7fb;
  --bb-gray-100: #e8ecf5;
  --bb-gray-300: #c3cade;
  --bb-gray-500: #7d87a8;
  --bb-gray-700: #3d4666;
  --bb-gray-900: #101a45;

  /* Signature gradient */
  --bb-gradient: linear-gradient(135deg, #2160e6 0%, #12c4e6 100%);

  /* Typography */
  --bb-font-display: "Poppins", "Segoe UI", system-ui, sans-serif;
  --bb-font-body: "Inter", "Segoe UI", system-ui, sans-serif;

  /* Radii & shadow */
  --bb-radius-card: 14px;
  --bb-radius-btn: 8px;
  --bb-shadow-card: 0 4px 20px rgba(16, 26, 69, 0.08);
}
```

### Applying the system — quick checklist

- [ ] **Hero:** signature gradient (`--bb-gradient`) or a full-bleed real photo with a navy scrim; two-tone Poppins headline (bold line + lighter line); white primary button on gradient, blue primary button on photo/white.
- [ ] **Headings:** Poppins 600/700, navy ink, slight negative tracking at large sizes; two-tone pattern for hero/section intros.
- [ ] **Body copy:** Inter 400/500, `--bb-gray-700` or `--bb-ink` on white, never smaller than 15–16px for paragraphs.
- [ ] **Buttons:** primary = Electric Blue fill / white text; outline = navy border, transparent fill; never use crimson as a button fill for primary/repeated actions.
- [ ] **Cards:** rounded, soft shadow, hover lift + blue border; optional crimson/blue top-edge or left-edge accent for category marking.
- [ ] **Links:** Electric Blue, underline on hover, no other color used for inline links.
- [ ] **Section breaks:** crimson vertical bar next to a section title, OR a full-bleed deep-navy statement block — pick one per document, don't mix both in the same transition.
- [ ] **Crimson usage audit:** count crimson elements on the page — if it's more than "one bar + one CTA + one bold word," pull back.
- [ ] **Imagery:** real people/real chargers/real settings, warm light, no generic tech stock; product shots get the cyan glow treatment only when isolated on a plain/soft-color backdrop.
- [ ] **Logo:** ring mark + wordmark on white/navy; ring mark alone as favicon/icon; use `mix-blend-mode: screen` for the animated glow mark on dark backgrounds only.

---

## 10. Brand Facts & Contacts

| | |
|---|---|
| Company | BrightBlu — intelligent EV charging solutions |
| Product line | Jolt (Jolt Home, Jolt Business) |
| Mission | Power the EV transition for the next billion EV drivers |
| R&D | Pune, India |
| Manufacturing | Verna Industrial Estate, Goa — ISO 9001:2015 & ISO 14001:2015 |
| HQ address | Plot no 33 2/59, Pan Card Club Rd, Samarth Colony, Baner, Pune, Maharashtra 411045 |
| Contact | charge@brightblu.com |
| Web | www.brightblu.com |
| Tagline (primary) | "Intelligent Charging Solutions for Electric Vehicles — at home, office and across town" |
| Tagline (brand statement) | "DESIGNED IN INDIA, POWERING THE WORLD." |
| Tagline (product promise) | "Easy to install · Easy to use · Easy to maintain." |

**Legal note (from the brand book footer):** BrightBlu reserves all rights to the brand book document, installation photography, and app screenshots contained in it. Reproduction or third-party disclosure requires prior written permission. Apply the same care when reusing brand-book imagery outside BrightBlu-owned properties.

---

*This document is a living reference. When BrightBlu's brand book is revised, update the facts, tokens, and imagery guidance here to match — this file should never drift from the source of truth for longer than one release cycle.*
