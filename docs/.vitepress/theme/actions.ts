// VitePress keeps its layout mounted during navigation. Delegate to the
// current DOM instead of retaining references to a particular page.
export async function handleDocsClick(event: MouseEvent): Promise<void> {
  const target = event.target;
  if (!(target instanceof Element)) return;

  const theme = target.closest<HTMLButtonElement>("button.night-switch");
  const homepage = theme?.closest(".teammates");
  if (theme && homepage) {
    const dark = homepage.classList.toggle("night");
    theme.setAttribute("aria-checked", String(dark));
    const table = homepage.querySelector<HTMLSourceElement>("source.night-table");
    if (table) table.media = dark ? "all" : "not all";
    const reply = theme.querySelector(".reply");
    if (reply) reply.textContent = dark ? "How’s this?" : "Done! Try it.";
    return;
  }

  if (target instanceof HTMLDialogElement && target.matches(".team-demo")) {
    target.close();
    return;
  }

  const launch = target.closest("button[data-team-demo]");
  if (launch) {
    const dialog = launch.closest("article")?.querySelector("dialog");
    const video = dialog?.querySelector("video");
    if (!dialog || !video) return;

    dialog.showModal();
    dialog.addEventListener("close", () => video.pause(), { once: true });
    try {
      await video.play();
    } catch {
      // Keep the native controls available if the browser blocks playback.
    }
    return;
  }

  const play = target.closest<HTMLButtonElement>("button[data-play-video]");
  const film = play?.parentElement?.querySelector("video");
  if (play && film) {
    film.controls = true;
    play.hidden = true;
    try {
      await film.play();
    } catch {
      play.hidden = false;
      film.controls = false;
    }
    return;
  }

  const button = target.closest<HTMLButtonElement>("button[data-command]");
  const command = button?.dataset.command;
  if (!button || !command || button.disabled) return;

  const label = button.textContent;
  button.disabled = true;
  try {
    await copyToClipboard(command);
    button.dataset.copied = "";
    button.textContent = button.dataset.copiedLabel ?? "Copied";
  } catch {
    button.textContent = "Copy failed";
  } finally {
    window.setTimeout(() => {
      delete button.dataset.copied;
      button.textContent = label;
      button.disabled = false;
    }, 1600);
  }
}

async function copyToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.readOnly = true;
  textarea.style.cssText = "position:fixed;left:-9999px";
  const previous = document.activeElement;
  document.body.append(textarea);
  try {
    textarea.select();
    if (!document.execCommand("copy")) throw new Error("Copy failed");
  } finally {
    textarea.remove();
    if (previous instanceof HTMLElement)
      previous.focus({ preventScroll: true });
  }
}
