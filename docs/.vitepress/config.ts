import { defineConfig } from "vitepress";

import { SRC_EXCLUDE } from "./published.mjs";

function publicBase(): string {
  const raw = process.env.DOCS_BASE ?? process.env.VITEPRESS_BASE ?? "/";
  const prefixed = raw.startsWith("/") ? raw : `/${raw}`;
  return prefixed.endsWith("/") ? prefixed : `${prefixed}/`;
}

const base = publicBase();
const publicSite = new URL(base, "https://anima.meetquinn.ai");
const shareImage = new URL("brand/anima-social.png", publicSite).href;
const shareAlt = "Anima. AI teammates for your whole team.";

export default defineConfig({
  base,
  // Internal design/PRD material lives under docs/design/ for engineering
  // reference; it must never be built into the public site. Defined in
  // ./published.mjs so the docs-voice checker gates exactly what we publish,
  // rather than its own reading of this file.
  srcExclude: SRC_EXCLUDE,
  description:
    "Anima turns coding agents like Claude Code and Codex into AI teammates for your whole team.",
  head: [
    [
      "link",
      { rel: "icon", type: "image/svg+xml", href: `${base}favicon.svg` },
    ],
    ["link", { rel: "icon", type: "image/x-icon", href: `${base}favicon.ico` }],
    ["link", { rel: "apple-touch-icon", href: `${base}apple-touch-icon.png` }],
  ],
  // Share previews are read from the initial HTML, before the client app runs.
  transformHead({ page, title, description }) {
    if (page === "404.md") return [];
    const path = page
      .replace(/(^|\/)index\.md$/, "$1")
      .replace(/\.md$/, ".html");
    return [
      ["meta", { property: "og:site_name", content: "Anima" }],
      ["meta", { property: "og:type", content: "website" }],
      ["meta", { property: "og:url", content: new URL(path, publicSite).href }],
      ["meta", { property: "og:title", content: title }],
      ["meta", { property: "og:description", content: description }],
      ["meta", { property: "og:image", content: shareImage }],
      ["meta", { property: "og:image:type", content: "image/png" }],
      ["meta", { property: "og:image:width", content: "1200" }],
      ["meta", { property: "og:image:height", content: "630" }],
      ["meta", { property: "og:image:alt", content: shareAlt }],
      ["meta", { name: "twitter:card", content: "summary_large_image" }],
      ["meta", { name: "twitter:title", content: title }],
      ["meta", { name: "twitter:description", content: description }],
      ["meta", { name: "twitter:image", content: shareImage }],
      ["meta", { name: "twitter:image:alt", content: shareAlt }],
    ];
  },
  lang: "en-US",
  lastUpdated: true,
  title: "Anima",
  // VitePress's default code colors fall below 4.5:1 on the paper background.
  markdown: {
    theme: { light: "github-light-default", dark: "github-dark-default" },
  },
  themeConfig: {
    editLink: {
      pattern: "https://github.com/MeetQuinn/anima/edit/main/docs/:path",
      text: "Edit this page on GitHub",
    },
    logo: {
      light: "/brand/anima-mark.svg",
      dark: "/brand/anima-mark-dark.svg",
      alt: "Anima",
    },
    nav: [
      {
        text: "Docs",
        link: "/guide/",
        activeMatch:
          "^/(guide|reference|concepts|configuration|deployment|service-runbook|security-and-data)",
      },
      {
        text: "Use Cases",
        link: "/use-cases/run-a-software-team",
        activeMatch: "^/use-cases/",
      },
      {
        text: "Architecture",
        link: "/architecture/overview",
        activeMatch: "^/architecture/",
      },
    ],
    search: {
      provider: "local",
    },
    // One group per reader task. Exact rules live under Reference, so guides
    // stay short. Pages written for the agents themselves (/agent/) keep their
    // addresses but are not listed. Contributor pages are on GitHub.
    sidebar: [
      {
        text: "Get started",
        items: [
          { text: "Welcome", link: "/guide/" },
          { text: "Set up your first teammate", link: "/guide/quickstart" },
          {
            text: "Work with an AI teammate",
            link: "/guide/working-with-your-agent",
          },
        ],
      },
      {
        text: "Build a teammate",
        items: [
          { text: "Give it tools and access", link: "/guide/tools-and-access" },
          { text: "Teach it how you work", link: "/guide/knowledge-base" },
          { text: "Give it a skill", link: "/guide/skills" },
          {
            text: "Build an AI team",
            link: "/guide/how-your-agents-work-as-a-team",
          },
          {
            text: "Example: a software team",
            link: "/use-cases/run-a-software-team",
          },
          {
            text: "Example: respond to alerts",
            link: "/use-cases/external-events-via-slack",
          },
        ],
      },
      {
        text: "Connect",
        items: [
          { text: "Slack", link: "/guide/connect-slack" },
          { text: "Feishu", link: "/guide/connect-feishu" },
          { text: "Linear", link: "/guide/connect-linear" },
          { text: "Zoom (preview)", link: "/guide/connect-zoom" },
          { text: "Claude Code, Codex & more", link: "/guide/providers" },
        ],
      },
      {
        text: "Run Anima",
        items: [
          { text: "Fix a problem", link: "/guide/troubleshooting" },
          { text: "Use the dashboard", link: "/guide/using-the-dashboard" },
          { text: "Open it from another device", link: "/guide/remote-access" },
          { text: "Update Anima", link: "/guide/updating-anima" },
          { text: "Back up or move", link: "/guide/backup-and-restore" },
          { text: "Security and data", link: "/security-and-data" },
        ],
      },
      {
        text: "Reference",
        collapsed: true,
        items: [
          { text: "Words we use", link: "/concepts" },
          { text: "Settings", link: "/configuration" },
          { text: "Commands and services", link: "/deployment" },
          { text: "Service recovery", link: "/service-runbook" },
          { text: "Dashboard", link: "/reference/dashboard" },
          { text: "Coding agents", link: "/reference/providers" },
          { text: "Linear", link: "/reference/linear" },
          { text: "Zoom", link: "/reference/zoom" },
          { text: "Do-not-contact list", link: "/reference/contact-limits" },
          { text: "Architecture", link: "/architecture/overview" },
          {
            text: "Memory and context",
            link: "/architecture/memory-and-context",
          },
        ],
      },
    ],
    siteTitle: "Anima",
    socialLinks: [
      { icon: "github", link: "https://github.com/MeetQuinn/anima" },
    ],
  },
});
