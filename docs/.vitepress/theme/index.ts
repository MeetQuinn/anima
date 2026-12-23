import DefaultTheme from "vitepress/theme-without-fonts";
import { h, onBeforeUnmount, onMounted } from "vue";
import { handleDocsClick } from "./actions";
import "./docs.css";
import "./architecture.css";
import "./docs-home.css";
import "./teammates.css";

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
