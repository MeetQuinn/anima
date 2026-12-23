import DefaultTheme from "vitepress/theme-without-fonts";
import { h, onBeforeUnmount, onMounted } from "vue";
import type { Theme } from "vitepress";
import { handleDocsClick } from "./actions";
import { Chat, Meet, Say } from "./docs-parts";
import "./docs.css";
import "./architecture.css";
import "./docs-home.css";
import "./docs-parts.css";
import "./teammates.css";

export default {
  ...DefaultTheme,
  enhanceApp({ app }) {
    app.component("Chat", Chat);
    app.component("Meet", Meet);
    app.component("Say", Say);
  },
  Layout: {
    setup() {
      onMounted(() => document.addEventListener("click", handleDocsClick));
      onBeforeUnmount(() =>
        document.removeEventListener("click", handleDocsClick),
      );

      return () => h(DefaultTheme.Layout);
    },
  },
} satisfies Theme;
