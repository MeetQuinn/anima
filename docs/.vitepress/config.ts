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
    ["link", { rel: "icon", type: "image/svg+xml", href: `${base}favicon.svg` }],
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
      { text: "Docs", link: "/guide/" },
      {
        text: "Use Cases",
        link: "/use-cases/external-events-via-slack",
      },
      { text: "Architecture", link: "/architecture/overview" },
    ],
    search: {
      provider: "local",
    },
    sidebar: [
      {
        text: "Start",
        items: [
          { text: "Documentation", link: "/guide/" },
          { text: "Quickstart", link: "/guide/quickstart" },
          { text: "Connect Slack", link: "/guide/connect-slack" },
          { text: "Connect Feishu", link: "/guide/connect-feishu" },
          { text: "Connect Linear", link: "/guide/connect-linear" },
          { text: "Connect Zoom", link: "/guide/connect-zoom" },
          { text: "Provider setup", link: "/guide/providers" },
          { text: "Concepts", link: "/concepts" },
        ],
      },
      {
        text: "Work with agents",
        items: [
          {
            text: "Work with one agent",
            link: "/guide/working-with-your-agent",
          },
          {
            text: "Run an agent team",
            link: "/guide/how-your-agents-work-as-a-team",
          },
          { text: "Use a knowledge base", link: "/guide/knowledge-base" },
          { text: "Use skills", link: "/guide/skills" },
        ],
      },
      {
        text: "Operate Anima",
        items: [
          {
            text: "Use the dashboard",
            link: "/guide/using-the-dashboard",
          },
          { text: "Update Anima", link: "/guide/updating-anima" },
          { text: "Runtime and services", link: "/deployment" },
          { text: "Configuration reference", link: "/configuration" },
          { text: "Recover local services", link: "/service-runbook" },
          { text: "Back up and restore", link: "/guide/backup-and-restore" },
        ],
      },
      {
        text: "Evaluate and understand",
        items: [
          { text: "Architecture overview", link: "/architecture/overview" },
          { text: "Memory and context", link: "/architecture/memory-and-context" },
          { text: "Security and data", link: "/security-and-data" },
        ],
      },
      {
        text: "Use cases",
        items: [
          {
            text: "Set up a software team",
            link: "/use-cases/run-a-software-team",
          },
          {
            text: "Connect external events through Slack",
            link: "/use-cases/external-events-via-slack",
          },
        ],
      },
      {
        text: "Agent runtime reference",
        items: [
          { text: "Agent platform guide", link: "/agent/guide" },
          { text: "Agent command reference", link: "/agent/reference" },
          { text: "Recipes for common moments", link: "/agent/recipes" },
          { text: "Feishu runbook", link: "/agent/feishu" },
          { text: "Participating in Zoom meetings", link: "/agent/zoom" },
        ],
      },
      {
        text: "Contributor reference",
        items: [
          { text: "Codebase internals", link: "/architecture/internals" },
          { text: "Provider layer", link: "/runtime-providers" },
          { text: "Activity events", link: "/activity-events" },
        ],
      },
    ],
    siteTitle: "Anima",
    socialLinks: [
      { icon: "github", link: "https://github.com/MeetQuinn/anima" },
    ],
  },
});
