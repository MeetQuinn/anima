import { defineComponent, h } from "vue";
import { withBase } from "vitepress";

// The few parts the documentation pages add to plain Markdown. The people and
// AI teammates are the ones on the homepage.

/** Opens a page: the title and its first paragraph beside a teammate. */
export const Meet = defineComponent({
  props: {
    art: { type: String, required: true },
    tone: { type: String, default: "mint" },
  },
  setup:
    (props, { slots }) =>
    () =>
      h("div", { class: ["docs-meet", props.tone] }, [
        h("div", { class: "docs-meet-copy" }, slots.default?.()),
        h("div", { class: "docs-meet-art" }, [
          h("img", { src: withBase(`/home/${props.art}`), alt: "" }),
        ]),
      ]),
});

/** An example conversation. */
export const Chat = defineComponent({
  props: { place: { type: String, required: true } },
  setup:
    (props, { slots }) =>
    () =>
      h("div", { class: "docs-chat" }, [
        h("div", { class: "docs-chat-place" }, props.place),
        slots.default?.(),
      ]),
});

const AI_TEAMMATES = new Set(["Kai", "Milo", "Nora"]);

/** One message in an example conversation. */
export const Say = defineComponent({
  props: { who: { type: String, required: true } },
  setup(props, { slots }) {
    const ai = AI_TEAMMATES.has(props.who);
    const name = props.who.toLowerCase();
    return () =>
      h("div", { class: "docs-say" }, [
        ai
          ? h("img", {
              class: ["docs-face", name],
              src: withBase(`/home/face-${name}.svg`),
              alt: "",
            })
          : h("i", {
              class: ["docs-face", "person", name],
              "aria-hidden": "true",
            }),
        h("div", { class: "docs-say-text" }, [
          h("b", props.who),
          ai ? h("span", { class: "docs-ai" }, "AI") : null,
          slots.default?.(),
        ]),
      ]);
  },
});
