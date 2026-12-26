# Web app design

How the web app looks and how a page of it is put together. Read it before you add or change UI.

- **Values** (text, colour, corners, shadows) are in `src/index.css`.
- **Parts** (buttons, fields, rows, menus, dialogs) are in `src/components/ui/`.
- **`/design`** shows every part in every state: run `pnpm dev`, then open `/design`. It is not in the production build.
- **`pnpm lint`** fails on a class outside the values and on a control written by hand, and names what to use.

A page only puts parts together. When a part can't do what you need, change the part, or add one, and show it on `/design`. Don't build a variant inside a page.

## Text

One class sets family, size, line height, weight and case. Add colour with its own class, and weight only with `font-medium` or `font-semibold`.

| Class          | For                                                                       |
| -------------- | ------------------------------------------------------------------------- |
| `type-figure`  | The one number a page is about                                            |
| `type-page`    | The title of a page                                                       |
| `type-title`   | The title of a dialog, a column or a pane; a figure                       |
| `type-section` | The heading of a section (use `Section`)                                  |
| `type-name`    | The name of a thing, or the value of a fact                               |
| `type-body`    | What is read or walked through: messages, paragraphs, navigation          |
| `type-ui`      | Labels, buttons, notes. The default: text without a role gets it          |
| `type-meta`    | Times, counts, the small line under a name                                |
| `type-label`   | A tab, a tag, the kind of a step                                          |
| `type-code`    | An id, a command, a key, a path inside other text                         |
| `type-field`   | Inside a field. It is 16px on a phone, where iOS zooms into anything less |

Two things are set once, on `body`, for all text: a sliver of space between Chinese and Latin letters or digits, and no last line of one or two characters. Code and fields show exactly what is there.

Three inks: `text-text` for what matters, `text-text-muted` for labels and notes, `text-text-subtle` for times, counts and placeholders. If a page needs a fourth, it is saying too much.

## Colour

- The page is `surface`. Side columns and code are `surface-sunken`. Fields, menus and tags are `surface-raised`.
- `accent` marks what is selected and links inside a document. It is not decoration and not a button colour.
- `health-*` says how something is going, always with a word or an icon beside it. As text, a warning is `health-warn-ink`.

## Shape and space

- Corners: `rounded-sm` for tags and code, `rounded-md` for what you press or type in, `rounded-lg` for dialogs, menus and pictures.
- Shadows: `shadow-lift` for the selected row, `shadow-deep` for menus. Nothing else floats.
- Spacing is Tailwind's 4px scale. No pixel values in brackets.
- Heights: 44px for anything pressed on a phone. Above that, 36px in forms and dialogs, 32px in rows and lists, 28px in a header, and 40px in a menu of a few pages that never grows. The parts already do this.
- Icons are lucide: `size-3` beside small text, `size-3.5` in a button or a row, `size-4` on their own, `size-5` on their own on a phone.
- Separate with space first, then a hairline. A frame is for something you can press or type in.

## Buttons

What a button does decides its weight:

| `variant`     | Does                                                     | Example             |
| ------------- | -------------------------------------------------------- | ------------------- |
| `default`     | Moves on. At most one per screen                         | Save, Continue      |
| `outline`     | Another way that also gets there, or acts on the spot    | Upload, Restart     |
| `quiet`       | Leaves                                                   | Cancel, Skip, Back  |
| `offer`       | Something new that can wait, in a list                   | Update              |
| `destructive` | Can't be taken back. Only as the last step of a question | Remove in a confirm |

Only a link that opens another page is underlined (`TextLink`).

Where it stands:

- **Dialog:** moving on is at the bottom right, Cancel or Skip to its left, Back or Disconnect at the bottom left.
- **Full page, and any page on a phone:** buttons fill the column, one under the other. Back is at the top.
- **Row or list:** at the end of the row, size `row`.
- **A row that opens a dialog:** `RowButton`. The whole row is pressed. It ends in a small icon, or in a button that says what to do ("Review") when something there needs the user. What isn't in use and can wait is greyed and ends in a plus (`add`). An arrow is only for what opens in place, or for the next page on a phone.
- **Numbered step:** under the step it belongs to.
- Changing a value that is seldom changed: press the value itself (`Editable`). The pencil shows on hover.

## Putting a page together

- `Section` is a part of a page. `Rows` and `Row` are facts about one thing. `List` is things of one kind.
- A list beside the page it opens is a sunken column of `SideRow`s, in size `menu` when it is a few pages that never grow; a tree is `TreeRow`s.
- What few people need goes behind a `Disclosure` named "Advanced".
- One control that stays in place is better than a second one that appears.
- What the whole server shares is set in Settings, not inside one agent.
- What works needs no words. A line under a value is for what is wrong, and what to do about it.
- Don't write "not connected" or "not enabled" beside a button that says "Connect" or "Enable".

## While it loads, when it is empty, when it fails

| State                  | Part                                                                 |
| ---------------------- | -------------------------------------------------------------------- |
| Loading, nothing yet   | `Loading`                                                            |
| Nothing there          | `Empty`: one short sentence                                          |
| It didn't load         | `LoadError`, with Retry                                              |
| An action failed       | `InlineError` under the control; what was typed stays                |
| An action is running   | The button says so and is disabled, or `Working`                     |
| It worked              | Nothing, if the page shows the result. Otherwise `Done`              |
| Read this first        | `Notice` in a dialog or a form, `Strip` across a page                |
| It can't be taken back | `ConfirmDialog`, `destructive`                                       |
| We advise against it   | `ConfirmDialog` with `confirmVariant="quiet"`: the safe answer leads |

## Words

- Short and plain, in sentence case. A button is a verb: "Create agent", not "Submit".
- A failure says what didn't happen, with a full stop: "Couldn’t save the name."
- Curly apostrophes and "…" in what the reader sees.
- Times are in the reader's own time zone (`lib/format.ts`).
- Long explanations and ids don't belong in a dialog. Link to where they are.

## Phone and keyboard

- Check a change at 390px wide as well as on a desktop. A dialog is a full sheet there, and nothing scrolls sideways.
- A phone has no hover. What shows on hover must also show there (`onHover` in `button.tsx`).
- Everything pressed can be reached with Tab and shows the focus ring. A dialog gives focus back to what opened it; `Dialog` and `Menu` do this for you.
- An icon alone needs a `label` (`IconButton`).
