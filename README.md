# Live View Design

A plugin for Claude Code. Watch your website while Claude builds it, and step in: comment on an element, pause Claude, or go back to a design you liked.

[Leer en español](README.es.md)

![The console: the live site, a comment being written on a price, and the checkpoints below](docs/console-en.png)

## What it does

- **You see the page as it is written.** HTML and CSS are painted while Claude is still writing them, before the file is saved. Components (React, Vue, Svelte, Astro) appear as soon as they are saved.
- **You comment on what you see.** Pick an element and write. Claude gets your words with the element's selector, its size, its text and the file it probably comes from.
- **You decide when Claude goes on.** Pause before its next step, stop it, or let it continue with a comment.
- **You can go back.** Each turn that changes the site leaves a checkpoint with a capture. Restoring one takes a click and a confirmation.
- **It works from your phone too**, on your own Wi-Fi.

It starts by itself when Claude writes a visual file. Everything runs on your computer.

## Install

You need [Claude Code](https://code.claude.com/docs) 2.1.345 or later and [Node.js](https://nodejs.org) 20 or later.

In a Claude Code session in the terminal:

```
/plugin install live-view-design --marketplace albertomf1979/live-view-design
```

Or from the shell:

```bash
claude plugin install live-view-design --marketplace albertomf1979/live-view-design
```

Then open a new session. Installed this way, it also works in the Code tab of the desktop app.

## First use

1. Open Claude Code in your project's folder, or in an empty one.
2. Ask for something you can see: "Make a landing page for a bike shop".
3. The live view opens by itself: in the app's own browser on desktop, or in your browser if you use the terminal. The panel opens beside the chat.

If something does not open, for example the panel in a narrow terminal, type `/live`.

## How it works

1. When Claude writes a page, a style sheet or a component, the plugin starts a small local server for that project.
2. Plain HTML is served as it is. If the project has a `dev` script, the plugin starts it, or uses the one you already have running.
3. While Claude writes, the plugin reads the text as it arrives and sends it to the page. That is why you see it before it is saved.
4. Your comments, Pause and Stop reach Claude through the same plugin, in the session you have open.

There are three places to use it:

| Place | What it is for |
|---|---|
| **Live view** | Your site, with a button to comment on an element |
| **Panel**, beside the chat | What is being written, a comment box, Pause and Stop, the last checkpoints |
| **Console**, in the browser | All of it together: the site at three widths, comments, controls and every checkpoint |

## Comment on an element

In the live view or in the console, press **Comment on an element** and pick it with the mouse, or with the arrows and Enter. Write the comment beside it. Esc leaves.

If Claude is working, the comment goes into the current turn. If not, it starts a new one.

The button in the view can be hidden with its ×. The console keeps its own.

## Pause, stop and continue

- **Pause** holds the next thing Claude is about to do and tells you what it is. You can add a comment before continuing.
- **Stop** cuts the turn at once. What was half-written is kept, and `/live` tells you where.
- **Continue** picks up where Claude left off.

## On your phone

<img src="docs/phone-en.png" alt="The console on a phone: Claude is paused, and the site is below" width="260">

Press **Open on your phone** in the panel, or type `/live mobile`. Scan the code with the phone's camera. From there you can watch the site, comment on an element with your finger, pause, stop and continue.

- The phone must be on the same Wi-Fi as the computer. There is no access from outside it.
- Anyone with the link can see the site and give Claude orders. Use it only on a Wi-Fi you trust: the connection is not encrypted.
- Access closes after 30 minutes unused, when the session ends, when the network changes, or when you press **Close access**. The old link stops working.

## Checkpoints

A checkpoint keeps the site's code as it is at that moment, with a capture of the page.

- One is saved when Claude finishes a turn that changed the site. The **Checkpoint** button saves one whenever you want.
- The console shows them all; the panel beside the chat, the last three. `/live checkpoints` opens them.
- **Restore** first shows which files go back and asks you to confirm. It saves what is there now before writing, so you can come back. It never deletes a file: those created later stay.
- Claude is told which files changed, so it reads them again before editing them. You cannot restore while Claude is working, in any session open on the folder.
- In a folder that holds several projects, you choose which ones go back.

### What a checkpoint does not keep

- Images (other than SVG), fonts, video and data files such as JSON or Markdown. They stay as they are when you restore.
- Hidden files and folders, such as `.env` and `.git`, and `node_modules`, `dist`, `build`, `out` and `coverage`.
- Files over 2 MB.
- The conversation with Claude.

In a folder with more than 5,000 code files, or 100 MB of code, there are no checkpoints: open Claude Code in the project's own folder.

Captures need Chrome, Edge or Brave on the computer. Without one, checkpoints work the same, without a picture.

### How many are kept

The last 50 of each project, up to 500 MB. The oldest go first. To change it, add this to the project's `project.json`, in `~/.live-view-design/projects/<project>/`:

```json
"checkpoints": { "max": 100, "megabytes": 1000 }
```

It is read when Live View Design starts: `/live stop` and `/live` apply it. Everything is kept on your computer, in that folder.

### How they differ from `/rewind` and Git

| | Checkpoints | `/rewind` | Git |
|---|---|---|---|
| Goes back | The site's code | Code, conversation or both | What you committed |
| You choose by | A capture of the page | The message you sent | The commit |
| Includes changes made outside Claude | Yes | No | Yes, once committed |
| Meant for | Coming back to a design you liked | Undoing a turn with Claude | The project's history, shared |

Checkpoints do not touch Git: no commits, no stashes, no branches. They do not replace it either.

## Projects

| Project | Tried with | While Claude writes | When it is saved |
|---|---|---|---|
| Plain HTML and CSS | | Painted live | Instantly |
| Vite with React | Vite 8.4, React 19.3 | CSS painted live, code in the panel | Without reloading |
| Vite with Vue | Vite 8.4, Vue 3.5 | CSS painted live, code in the panel | Without reloading |
| Next.js | 16.5 | CSS painted live, code in the panel | Without reloading |
| Astro | 7.5 | CSS painted live, code in the panel | Reloads |
| SvelteKit | 3.5 | CSS painted live, code in the panel | Without reloading |
| Any other with a `dev` script | | CSS painted live, code in the panel | Reloads |

The last row works, but `/live` marks it "unverified": it covers too many tools to try them all.

If the project's dependencies are not installed, the plugin tells you and does not install them.

If you stop the `dev` you had open, the plugin waits ten seconds for you to start it again, and then starts its own. To open yours later in Next.js, which allows only one per folder, type `/live stop` first.

## Commands

| Command | What it does |
|---|---|
| `/live` | Shows the state and opens the view. Turns the plugin on if it was off |
| `/live mobile` | Opens the access for your phone |
| `/live checkpoints` | Opens the checkpoints |
| `/live stop` | Turns it off for this session |
| `/live off` | Stops it from starting by itself in this project |

## Your files and your data

- The plugin never writes in your project, except when you restore a checkpoint. Your `dev` script may: Next.js 16 writes an `AGENTS.md` whenever it starts, whoever starts it. `agentRules: false` in its configuration stops it.
- Nothing is sent anywhere: no account, no analytics, no external service. The server listens only on `127.0.0.1`, and on your local network only while you have the phone's access open.
- Checkpoints, captures and logs are kept in `~/.live-view-design/`, on your computer.
- The server closes by itself after two hours with nobody using it.

## Known limits

- Checked by hand on macOS. On Linux and Windows, only by the automatic tests.
- On Windows, and on Linux without `lsof`, the plugin may not recognise a `dev` you already have open, or may take the one of another project if both use the port in `launch.json`.
- The console on a phone has been tried in the iPhone simulator and in Chrome with an emulated finger, not yet on a real iPhone or Android.
- Safari cannot comment on the site in its own tab: use the console, which shows it inside.
- Styles written inside `.vue`, `.svelte` and `.astro` files are seen when they are saved, not while they are written.
- If your organisation does not allow plugins that change Claude Code's interface, the view and the checkpoints still work. The panel, the comments and the live painting do not.

## If something goes wrong

- `/live` shows the state of each part: project, view, dev server and warnings.
- The log is in `~/.live-view-design/logs/`.
- [Open an issue](https://github.com/albertomf1979/live-view-design/issues) with what `/live` says. Remove the console's link first: it carries your key.

## Uninstall

```bash
claude plugin uninstall live-view-design
```

Your checkpoints stay in `~/.live-view-design/`. Delete that folder if you do not want them.

## For contributors

```bash
git clone https://github.com/albertomf1979/live-view-design.git
cd live-view-design
npm test
claude plugin test .
claude --plugin-dir .
```

There are no dependencies to install. `npm test` covers the server and the pages, some of them in a real browser if you have one. `claude plugin test .` covers the panel and the commands.

## License

[MIT](LICENSE) © Alberto Martín Fernández
