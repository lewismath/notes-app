# Notes

A small, clean Markdown notes app for iPhone, Mac (Apple silicon and Intel) and anything else with a modern browser.
Notes sync through a private GitHub repository, with one `.md` file per note.

- **Markdown**, rendered with GitHub-flavoured Markdown.
- **Checkboxes**: write `- [ ] task` and `- [x] done`, or use the **☐ Task** button. Tap a box in View mode to tick it.
  Pressing Enter on a checkbox or list line starts the next one.
- **Hashtags link notes.** `#ideas` groups every note with that tag. A tag that matches a note's title links to that
  note, so `#Shopping-List` links to the note called "Shopping List". Each note shows its *Linked notes* at the bottom.
- **Dates**: each file starts with a small header recording when the note was created and last edited:
  ```
  ---
  created: 2026-11-28T09:15:00+00:00
  updated: 2026-11-28T10:02:00+00:00
  ---
  ```
  The app keeps these up to date and hides them while you edit. GitHub shows them as a table, and other Markdown apps
  such as Obsidian understand them.
- **Works offline.** Notes are saved on the device and sync when you're back online.
- **Conflicts are never lost.** If a note changed on two devices, the other device's version is kept and yours is saved
  next to it as "Title (conflict …)".

## Setup (about 10 minutes, once)

### 1. Create two GitHub repositories
- **`notes`**: **private**. Your notes go here. Tick "Add a README" when creating it, or leave it empty; either works.
- **`notes-app`**: this code. It is published with GitHub Pages so your devices can open it.
  It contains no notes and no secrets.
  (Pages on a free account needs this repo to be public. That's fine, because it's only the app.)

### 2. Publish the app
Push this folder to `notes-app`, then go to **Settings → Pages**, choose **Deploy from a branch**, branch `main`, folder `/ (root)`.
After a minute the app is live at `https://<your-username>.github.io/notes-app/`.

### 3. Create an access token
GitHub → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**
- Repository access: **Only select repositories** → `notes`
- Permissions → Repository permissions → **Contents: Read and write**
- Expiration: up to you. When it expires, make a new one and paste it into Settings.

### 4. Install on each device
- **iPhone**: open the URL in Safari → Share → **Add to Home Screen**.
- **Mac (either kind)**: open it in Safari → **File → Add to Dock** (macOS Sonoma or later).
  On older macOS, use Chrome → ⋮ → **Cast, save and share → Install page as app**.

Then tap ⚙ and enter your username, `notes` as the repository, and the token.
To keep your notes in a subfolder of the repo, set **Folder** (for example `notes`).

## Notes
- The token is stored only in that device's browser storage, and is only ever sent to `api.github.com`.
- Syncing happens on launch, a few seconds after you stop typing, every 2 minutes while the app is open, and when you tap ↻.
- Every change is a commit, so GitHub keeps your full history and you can restore any old version there.
- Shortcuts on Mac: ⌘E switches Edit/View, ⌘⌥N makes a new note.
- No build step: plain HTML, CSS and JS. `vendor/` holds [marked](https://github.com/markedjs/marked) and
  [DOMPurify](https://github.com/cure53/DOMPurify).
