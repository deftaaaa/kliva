# Kliva

**Real songs, cleared for your content.**

Kliva is a music licensing marketplace. Brands, agencies and creators describe what they need, pick a song by an independent artist, see the price upfront and get a licence the same day. Both rights a song carries, the composition and the recording, are cleared in one licence.

Artists and labels list their songs non-exclusively and keep their rights. Early partners get 70% of every licence for their first 12 months.

Status: prototype, pre-launch.

## What's in this repo

| Folder | What it is |
| --- | --- |
| `website/` | The landing page. One HTML file, no build step: a three.js hero, a song search demo, previews synthesised with WebAudio, and a waitlist that saves to Google Sheets. Open `index.html` in a browser. |
| `waitlist/` | Google Apps Script that stores waitlist sign-ups in a Google Sheet. Setup steps in `waitlist/README.md`. |
| `app/` | The MVP licensing flow: artist upload, Grok search for the site, Midtrans checkout and signed licence PDFs. See [app/README.md](app/README.md). |
| `grok-search/` | Brief-to-song search powered by the Grok API. |
| `brand/logo/` | Logo files (SVG): wordmark for dark and light backgrounds, a one-colour version and the app icon. |
| `brand/social/` | Profile photo, X header and first post image (PNG). |
| `pitch-deck/` | Source of the 40-slide pitch deck (Indonesian, earlier version). |

## The logo

The **v** in kliva is a check mark: a song that has been approved and licensed. The dot of the **i** is a record. The icon uses just those two shapes. Colours: black `#060609`, off-white `#F5F4FA`, and a holographic gradient `#FF8FD0 → #B69CFF → #6FD6FF → #7DFFCF → #FFF19A`.

## Grok search

Buyers rarely know genres or BPM. They know their brief. `grok-search` sends the brief and the catalogue to Grok, which works out the mood, genre, tempo and use case, then ranks the best-fitting songs with a one-line reason for each.

```bash
cd grok-search
XAI_API_KEY=your_key node search.mjs "Upbeat 30 second TikTok ad for a coffee brand"
```

Requires Node 18 or newer. Set `GROK_MODEL` to try another model.

## Pricing (draft)

| Plan | Price |
| --- | --- |
| Creator | $9 / month |
| Small business | $19 / month |
| Agency | $99 / month |
| Campaign | $300–3,000 per song |

## Contact

Rafael · deftarafael@gmail.com · X: [@KlivaMusic](https://x.com/KlivaMusic)
