import DefaultTheme from "vitepress/theme";
import { h, onBeforeUnmount, onMounted } from "vue";
import { handleDocsClick } from "./actions";
import "./architecture.css";
import "./docs-home.css";
import "./teammates.css";
import "./how-it-works.css";

export default {
  ...DefaultTheme,
  Layout: {
    setup() {
      onMounted(() => document.addEventListener("click", handleDocsClick));
      onBeforeUnmount(() =>
        document.removeEventListener("click", handleDocsClick),
      );

      return () => h(DefaultTheme.Layout);
    },
  },
};
