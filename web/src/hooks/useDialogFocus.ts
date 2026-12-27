import { useCallback, useEffect, useId, useRef, useState } from 'react';

/**
 * Focus lifecycle for modal dialogs.
 *
 * Several independent dialog implementations share this primitive. They keep
 * separate visual and copy APIs on purpose, but the focus contract must not
 * drift between them, so it lives here once:
 *
 *   - on open, focus moves into the dialog, landing on the safe control;
 *   - Tab and Shift+Tab stay inside the dialog, and inside a list opened from it;
 *   - on close, focus returns to whatever opened it.
 *
 * Deliberately NOT here: Escape. Dismissal rules differ per dialog (some gate it
 * on a busy commit, one closes a nested picker first), so each call site owns its
 * own Esc handling and this hook owns focus only.
 *
 * Neither the count nor the list of call sites is written down here: both are
 * claims the next commit falsifies. Ask git instead — but ask it for imports:
 *
 *   git grep -l "import.*useDialogFocus" -- web/src \
 *     | grep -v '\.test\.' | grep -v 'hooks/useDialogFocus'
 *
 * NOT `git grep -l useDialogFocus`: that matches prose as well as code, this file
 * included. Filter tests on both sides too: most matches are suites asserting on
 * the attribute, not dialogs declaring it.
 *
 * Returns per-instance `titleId` / `descriptionId` from `useId()` rather than
 * fixed strings: a hardcoded id would make `aria-labelledby` ambiguous the
 * moment two instances coexist, which they now do.
 */

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * The stack of open dialogs, oldest first. Only the last one — the topmost
 * dialog — traps Tab and restores focus on close.
 *
 * Without this, every open instance ran its own `window` capture-phase Tab
 * listener and contained focus to its own dialog unconditionally. Two live
 * instances then both handled one keypress: a Tab pressed mid-way through a
 * nested confirm was cancelled by the OUTER instance and dragged through the
 * outer dialog's own first control on the way, because the confirm portals to
 * `document.body` and so is not inside the outer dialog's subtree. The visible
 * result is a Tab that does not advance inside the confirm the user is looking
 * at, plus focus/blur on a control they cannot see.
 *
 * "Topmost" is "most recently opened", which is what a modal stack means and
 * what every real sequence in this app produces: a dialog is opened by a control
 * inside the dialog under it, one commit later. The one ordering this does NOT
 * model is a parent and child dialog opening in the SAME commit — React runs
 * child effects first, so the child would register first and the parent would
 * win. No call site does that today; a call site that needs it should say so
 * rather than rely on this comment being read.
 */
/**
 * One unfinished focus restoration: "focus came from here".
 *
 * A dialog that closes while another is open above it must not move focus — its
 * invoker sits behind the dialog the user is looking at. But it still holds the
 * only record of where focus came from, and dropping that record strands focus
 * on `document.body` the moment the dialog above it closes too: by then that one
 * is restoring to an invoker that was inside the dialog already gone. (Milo's
 * second red, on c6030732: the two closes happen in separate commits, so nothing
 * scheduled inside one commit can carry the chain.)
 */
interface PendingRestore {
  invoker: HTMLElement | null;
  dialog: HTMLElement | null;
}

interface OpenDialog {
  token: object;
  /**
   * Claims handed up by dialogs that closed underneath THIS one, nearest first.
   *
   * A claim belongs to a layer, not to the page. Keeping them in one global list
   * let any later close consume all of them, which is Milo's third red on
   * 3ad1d2af: with A, B and C open, closing A and then C focused A's opener —
   * behind the still-open B, a jump across a live modal layer. A closing dialog's
   * chain therefore travels to the dialog immediately above it and waits there.
   */
  inherited: PendingRestore[];
}

/**
 * Open instances, oldest first. Only the last one — the topmost dialog — traps
 * Tab and restores focus on close, and it restores only from its OWN chain.
 */
const openDialogs: OpenDialog[] = [];

/**
 * What focus goes back to. An item of a menu is gone by the time the dialog it opened
 * closes, so it is the button of that menu, which the menu is labelled by.
 */
function openerOf(focused: Element | null): HTMLElement | null {
  const menuButton = focused?.closest('[role="menu"]')?.getAttribute('aria-labelledby');
  const opener = (menuButton && document.getElementById(menuButton)) || focused;
  return opener instanceof HTMLElement ? opener : null;
}

function isTopmost(token: object): boolean {
  const top = openDialogs[openDialogs.length - 1];
  return top !== undefined && top.token === token;
}

export interface DialogFocusResult<InitialFocus extends HTMLElement = HTMLButtonElement> {
  /**
   * Attach to the element carrying `role="dialog"`. Needs `tabIndex={-1}`.
   *
   * Stays `HTMLDivElement`: a narrower ref object goes into any wider element's
   * `ref` slot, so this already fits the `<section>` sheet as well as the `<div>`
   * dialogs. The only root it would not fit is a native `<dialog>`, which no call
   * site uses — and if one appears, its `ref` type is a compile error, not a
   * silent focus bug.
   */
  dialogRef: React.RefObject<HTMLDivElement | null>;
  /**
   * Attach to the control that should hold focus when the dialog opens: the
   * cancel/dismiss button on a confirm, the first field on a form.
   *
   * Defaults to a button because every dialog on the hook today opens on one, but
   * a form dialog passes its own element type (`useDialogFocus<HTMLInputElement>`)
   * — landing a rename dialog's focus on Cancel instead of the field is a keyboard
   * user typing into nothing.
   */
  initialFocusRef: React.RefObject<InitialFocus | null>;
  /** Wire to the title element's `id` and the dialog's `aria-labelledby`. */
  titleId: string;
  /** Wire to the description element's `id` and the dialog's `aria-describedby`. */
  descriptionId: string;
  /**
   * Whether THIS dialog is currently the topmost open one.
   *
   * For call sites that own a dismissal rule and need to know whether another
   * dialog sits above them. The Server panel's Escape handler is the case that
   * forced it: the restart confirm portals over the panel, both listen on
   * `window`, and one Escape closed the confirm AND the panel underneath it.
   *
   * Deliberately shaped so that a caller can ask only about ITSELF. It takes no
   * argument and is bound to this instance, so there is no way to name, observe
   * or reach another dialog through it — the hook's token stays private and the
   * stack stays unreachable. The alternative, a free function taking a ref or a
   * token, would hand every call site the whole stack to answer a yes/no
   * question about one layer.
   *
   * Reads the stack when called, not when rendered, so an effect that closes
   * over it once still gets the current answer. The identity is stable for the
   * life of the instance, so it belongs in a dependency array without
   * re-subscribing the listener it guards.
   *
   * A dialog that is not open is never topmost: it is not in the stack at all.
   *
   * What this is NOT: a dismissal rule. It answers a question about layering;
   * what to do with the answer — close, close something else, ignore — stays at
   * the call site, for the same reason Escape itself is not in this hook.
   */
  isTopmostDialog: () => boolean;
}

export function useDialogFocus<InitialFocus extends HTMLElement = HTMLButtonElement>(
  open: boolean,
  /** For a shared panel whose caller owns the field: used in place of `initialFocusRef`. */
  callerFocusRef?: React.RefObject<HTMLElement | null>,
): DialogFocusResult<InitialFocus> {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const initialFocusRef = useRef<InitialFocus | null>(null);
  // Identity only — never read, only compared. A ref keeps it stable across
  // renders so the same instance keeps its place in the stack.
  const token = useRef<object>({});
  const baseId = useId();
  // A field with `autoFocus` has focus before any effect runs, so what had it until then
  // is read as the dialog first renders.
  const [focusedBefore] = useState(() => document.activeElement);

  // Empty dependency list on purpose: the answer lives in the module-level
  // stack and is read at call time, so nothing here goes stale, and the stable
  // identity is what lets a call site put this in an effect's dependency array
  // without tearing down and reattaching the listener it guards on every render.
  const isTopmostDialog = useCallback(() => isTopmost(token.current), []);

  // Stack membership and focus live in ONE effect so that "was I topmost when I
  // closed" can be answered at cleanup time. Splitting them meant the answer
  // depended on which cleanup React happened to run first, which is not a fact
  // this hook should be built on.
  useEffect(() => {
    if (!open) return;

    const self = token.current;
    openDialogs.push({ token: self, inherited: [] });

    // Captured for the cleanup: by the time it runs the dialog is usually
    // already unmounted, so reading the ref there would see null.
    const dialog = dialogRef.current;
    const focused = document.activeElement;
    const autoFocused = dialog?.contains(focused) ?? false;
    const invoker = openerOf(autoFocused ? focusedBefore : focused);

    // The safe control is the call site's choice. When it is unavailable —
    // ConfirmModal disables both buttons while a commit is in flight — fall back
    // to the dialog container so focus is never stranded on the page underneath,
    // which is what makes the dialog escapable by Tab.
    // Checked structurally rather than as `initial.disabled`: the element type is
    // the call site's choice now, and a `<div role="button">` has no such property
    // at all.
    const initial = callerFocusRef ? callerFocusRef.current : initialFocusRef.current;
    const unavailable = initial !== null && 'disabled' in initial && Boolean(initial.disabled);
    if (initial && !unavailable) initial.focus();
    else if (!autoFocused) dialog?.focus();

    return () => {
      const at = openDialogs.findIndex((entry) => entry.token === self);
      if (at === -1) return;
      const [closing] = openDialogs.splice(at, 1);

      // What this close is responsible for: its own invoker first, then whatever
      // closed underneath it and handed its chain up. Nearest the top first, so
      // restoring picks the shallowest place the user can carry on from.
      const chain: PendingRestore[] = [{ invoker, dialog }, ...(closing?.inherited ?? [])];

      // After the splice, index `at` holds the dialog that was immediately above
      // this one. Its existence IS "I was not topmost", and it is the layer the
      // chain belongs to now: closing under an open dialog must not move focus,
      // and the claim must not become consumable by some unrelated close higher
      // up the stack either.
      const above = openDialogs[at];
      if (above) {
        above.inherited = [...above.inherited, ...chain];
        return;
      }

      // Closing while topmost means this instance owned the page's focus, so it
      // is the one that hands it back — for itself and for the layers that closed
      // underneath it. Nothing outside its own chain is touched.

      // Only restore if focus is still ours to move; if something else took it in
      // the meantime, stealing it back would be the more surprising behavior.
      // "Ours" covers every dialog in the chain, not just this one.
      const active = document.activeElement;
      const ours =
        active === document.body ||
        !(active instanceof Node) ||
        chain.some((claim) => claim.dialog?.contains(active));
      if (!ours) return;

      // The first claim with a connected invoker wins. Later claims point at
      // controls that were inside dialogs which have since closed, so they are
      // skipped rather than focused into nothing.
      chain.find((claim) => claim.invoker?.isConnected)?.invoker?.focus();
    };
  }, [open, callerFocusRef, focusedBefore]);

  // Contain Tab / Shift+Tab. Listener sits on the window in capture phase so it
  // still fires if focus has escaped the dialog subtree.
  useEffect(() => {
    if (!open) return;
    const self = token.current;

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Tab') return;
      // A dialog under an open one is inert: it must not cancel keys, and it
      // must not move focus. Its own listener is still attached because it is
      // still mounted, which is exactly the bug this guard fixes.
      if (!isTopmost(self)) return;
      const root = dialogRef.current;
      if (!root) return;

      const active = document.activeElement;
      const inside = active instanceof Node && root.contains(active);
      // A list opened from the dialog (`Popover`, `Select`, `Menu`) is drawn outside it
      // and moves Tab by itself, back to the dialog when it closes.
      if (!inside && active?.closest('[data-base-ui-portal]')) return;

      // The selector's `[tabindex]` clause is not enough on its own: the shared
      // `Button` renders `tabindex="0"` even while disabled, so a disabled
      // Save/Remove matched it and became the dialog's "last" control. Wrapping
      // onto it called `focus()` on an element that cannot take focus, so
      // Shift+Tab cancelled the key and moved nothing — measured on the KB rename
      // dialog, whose Save is disabled until the label actually changes.
      // Checked structurally, like the initial-focus fallback: the element type
      // is the call site's choice and a `<div role="button">` has no such
      // property at all.
      const nodes = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (node) => !('disabled' in node && Boolean(node.disabled)),
      );
      if (nodes.length === 0) {
        event.preventDefault();
        root.focus();
        return;
      }

      const first = nodes[0]!;
      const last = nodes[nodes.length - 1]!;

      // The container itself is a reachable resting place, not just a wrapper:
      // opening while busy focuses it, and it keeps focus if the controls are
      // enabled later while the dialog stays open. `root.contains(root)` is
      // true, so treating that as "already inside" would let Tab fall through
      // to the page underneath — it must be handled as a boundary in both
      // directions instead.
      const atRoot = active === root;

      if (event.shiftKey) {
        if (!inside || atRoot || active === first) {
          event.preventDefault();
          last.focus();
        }
        return;
      }
      if (!inside || atRoot || active === last) {
        event.preventDefault();
        first.focus();
      }
    }

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open]);

  return {
    dialogRef,
    initialFocusRef,
    titleId: `${baseId}-title`,
    descriptionId: `${baseId}-description`,
    isTopmostDialog,
  };
}
