# Lumen

A chat website where you choose where the AI runs:

- **On this device**: free, no limits, private. The AI runs inside your browser with [WebLLM](https://github.com/mlc-ai/web-llm). It downloads once (about 1 to 6 GB, depending on the model) and needs a computer with a graphics card. Chrome or Edge work best.
- **Gemini**: free with daily limits. Get a key at [Google AI Studio](https://aistudio.google.com/apikey).
- **Claude**: paid per message. Get an API key in the [Claude Console](https://console.anthropic.com/settings/keys). A Claude Pro plan does not include API use.

You can upload pictures and PDFs, share a picture of one of your tabs (Chrome or Edge on a computer), pick a model, choose how hard it thinks (Effort), and go back to old chats.

## Publish with GitHub Pages

1. Open the repository on GitHub and go to **Settings**, then **Pages**.
2. Under **Build and deployment**, set **Source** to **Deploy from a branch**.
3. Pick the **main** branch and the **/ (root)** folder, then click **Save**.
4. After a minute or two, the site is live at `https://<your-username>.github.io/claude/`.

## Password

The site asks for a password when you open it. Only a fingerprint (hash) of the password is in the code, not the password itself. This keeps casual visitors out, but it is not strong security: someone who knows how to code could get past it. Your keys and chats are still only in your own browser.

## Where things are saved

Your API keys, settings and chats stay in your own browser (localStorage and IndexedDB). They are never put in this repository, and other people who open the site can't see them. Clearing your browser data deletes them.

## Files

- `index.html`: the page
- `style.css`: the look
- `app.js`: everything the page does (chats, uploads, Gemini, Claude, on-device AI)
- `worker.js`: runs the on-device AI in the background
