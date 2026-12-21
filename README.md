# chengyu.eu

[Chengyu Wang's personal site](https://chengyu.eu/) brings together a [blog](https://chengyu.eu/posts/), an [about page](https://chengyu.eu/about/) and [Chengyu Play](https://chengyu.eu/games/), a collection of browser games. The homepage introduces Chengyu and shows the four latest posts.

The site uses [Hugo](https://gohugo.io/) and a vendored copy of [Blowfish](https://blowfish.page/). The home, blog, article, profile and game pages share navigation, search, light and dark themes, and geometric illustrations. The homepage artwork uses WebGL 2 with a static fallback and respects reduced-motion preferences.

## Local preview

Use Hugo extended 0.165.0 or later. On macOS, install it with `brew install hugo`.

```bash
hugo server -D
```

Open [the local site](http://localhost:1313/). Hugo serves the content and browser games. For the production redirect rules, cache headers and Worker routing, use Wrangler from the repository root.

```bash
hugo --minify --baseURL http://127.0.0.1:8787/
wrangler dev --local --ip 127.0.0.1 --port 8787
```

Visit [home](http://127.0.0.1:8787/), [the blog](http://127.0.0.1:8787/posts/), [the game library](http://127.0.0.1:8787/games/) or [Qilu Guandan](http://127.0.0.1:8787/games/qilu-guandan/). Rebuild after editing content when using Wrangler.

## Editing the site

- Edit `content/_index.md` for the homepage introduction and `content/about/_index.md` for the profile.
- Add an article at `content/posts/<slug>/index.md` using the front matter from an existing post. The homepage and search index update at build time. Article pages retain the original links, heading navigation, syntax highlighting and image zoom.
- Configure menus and site parameters in `config/_default/`. Templates in `layouts/partials/home/`, `layouts/partials/journal/` and `layouts/partials/portal/` override the shared layout, editorial pages and game library. Their styles and scripts live in `assets/`.
- The theme is included directly in `themes/blowfish/`. A fresh checkout can build the site without fetching a submodule.

Several early posts were translated from the Chinese-language blog at mcetf.cn and retain their original publication dates. Those posts omit the original cover images. Other migrated images use their existing remote URLs.

## Adding a browser game

1. Place the public browser files in `static/play/<slug>/` with `index.html` at the root and relative asset paths. Keep the server, databases, credentials and archives outside that tree.
2. Add `content/games/<slug>/index.md` and a wide `cover.webp`. Set `title`, `category`, `weight`, `entry`, `description`, `players` and `orientation`. The Markdown body supplies the instructions. The catalog groups games by category and orders them by weight.
3. Optionally add a transparent `logo` and `shortcuts`. The player accepts declared modes and six-digit room codes. Follow `content/games/qilu-guandan/index.md` for an example.
4. Check mouse and touch input, the full-screen controls, favorites, mobile layouts and the link back to the library.

## Qilu Guandan

The Three.js browser build supports the tutorial, solo practice, four-player rooms and match review. Guest practice stays in the browser. [Online play](https://chengyu.eu/games/qilu-guandan/?mode=online) uses game accounts and six-digit room codes. Players can use different networks.

- [Player guide](docs/user/h5-multiplayer.md) covers joining a room, recovering a session and reviewing a deal.
- [Service guide](docs/agent/h5-multiplayer.md) covers local previews, the Cloudflare Durable Object, SQLite storage, recovery and tests.

The browser files in `static/play/qilu-guandan/` and the shared rules in `services/qilu/engine/` come from the same game build. Update both together when importing a new build.

## Production

Cloudflare Workers Builds watches the GitHub production branch, `main`. The Hugo build command is `hugo --gc --minify`. The [Worker configuration](wrangler.jsonc) serves `public/` on `chengyu.eu` and sends `/api/qilu/*` to the game gateway. The site preserves [legacy pagination redirects](static/_redirects) and [asset cache headers](static/_headers).

The same deployment publishes the static site and the game service. The `QILU_GAME` binding routes requests to a SQLite-backed Durable Object. Cloudflare provisions the database through the migration in `wrangler.jsonc`. The production Worker needs no external game host or proxy secret. Keep the binding, class and object name stable across releases.

After deployment, check Workers Builds, the homepage, a post, the game entry and [game service health](https://chengyu.eu/api/qilu/health). Confirm that separate accounts can join a room and receive each other's moves. Use local Wrangler instances for load tests.
