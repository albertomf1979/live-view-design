# What each dev server really says

Recorded on 21 December 2026 from five small projects, each started with its own `npm run dev` and without the plugin in
front. The project's folder is written as `/proyecto`; styles, icons and scripts were taken out of the error overlays.

| Field | What it holds |
|---|---|
| `output` | what it printed until it was ready |
| `rootStatus`, `root404` | how it answered `/`, and that page when it was a 404 (Astro with a `base`) |
| `stylesheets` | how the page carries its stylesheets, and how each one begins |
| `marks` | what an element says about the component it came from |
| `errors` | after breaking a component (`syntax`: it does not compile; `rendered`: it throws): the overlay left in the open page (`saved`), whether a fresh load shows one (`loaded`), and the status of that load |
| `lock` | the file where it writes down its own port |
| `creates` | what it writes in the project by itself |

Next.js writes `AGENTS.md` whenever somebody runs `next dev`, unless its configuration says `agentRules: false`.
