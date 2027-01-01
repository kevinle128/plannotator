/**
 * `plannotator inbox --help before-after`: every form of a question's change
 * lines (approval "before-after"), printed alone so an agent reads only this
 * when a question proposes a change. The tool's rule (`INBOX_CHANGE_RULE`)
 * ends by naming the command; the main `--help` lists it under "Help topics".
 *
 * Each form is a whole `:::question` block that core's parser reads as its
 * "Card:" line says (`inbox-help-before-after.test.ts` parses every one).
 * Words approved by the owner, 2026-11-18.
 */

import { INBOX_PLAN_HELP } from "@plannotator/core/inbox-actions";
import { INBOX_HELP_QUESTIONS_TOPIC, INBOX_QUESTIONS_HELP } from "./inbox-help-questions";

/** The topic's word, after `plannotator inbox --help`. */
export const INBOX_HELP_BEFORE_AFTER_TOPIC = "before-after";

export interface InboxBeforeAfterForm {
  title: string;
  /** A whole question block. */
  markdown: string;
  /** What the person sees, one line. */
  card: string;
}

export const INBOX_BEFORE_AFTER_FORMS: readonly InboxBeforeAfterForm[] = [
  {
    title: "One place, one line",
    markdown: [
      ":::question",
      "Rename the Settings heading over sound and notifications?",
      "You asked for a sound on every message, and that shipped today. This heading still says it rings only for questions.",
      "Where: Settings → General, the heading over the sound and notification rows.",
      "Before: When an agent asks you",
      "After: When an agent sends you something",
      "- [ ] Rename it — the heading matches what rings; can be changed back any time",
      "- [ ] Leave it — nothing to do, but people think only questions ring",
      "Recommended: Rename it",
      "Why: the old words are now wrong.",
      ":::",
    ].join("\n"),
    card: "the Where with a pin, then Now \"When an agent ~~asks you~~\" and After \"When an agent **sends you something**\".",
  },
  {
    title: "A block, with the lines around the change",
    markdown: [
      ":::question",
      "Change the sound dialog's sentence to match?",
      "You renamed the sound setting so it covers every message. This dialog, which people see once, still says the bell rings only for questions.",
      "Where: The one-time dialog The Inbox can ring now, the sentence under its title.",
      "Before:",
      "> **The Inbox can ring now**",
      "> A soft doorbell when an agent asks you something and this tab is hidden.",
      "> Turn it off · Keep it on",
      "After:",
      "> **The Inbox can ring now**",
      "> A soft doorbell when an agent sends you something and this tab is hidden.",
      "> Turn it off · Keep it on",
      "- [ ] Change it — the dialog and the setting say the same; can be changed back any time",
      "- [ ] Leave it — nothing to do, but the two disagree",
      "Recommended: Change it",
      "Why: people meet this sentence first.",
      ":::",
    ].join("\n"),
    card: "the changed line with the nearest line on each side, those dimmed (a longer run of unchanged lines shows as \"…\"); only \"asks\" → \"sends\" marked. `Before:` alone on its line, then `> ` lines (a paragraph, a list, a heading).",
  },
  {
    title: "An added line, inside its surroundings",
    markdown: [
      ":::question",
      "Add a lead sentence to the note?",
      "You said agents still ask you things in the chat while you are away. The note is the short text we put in each agent's instruction file; today it says the Inbox exists, not when to use it.",
      "Where: The Plannotator Inbox section in each agent's instruction file, right under its heading.",
      "Before:",
      "> **Plannotator Inbox**",
      "> The person keeps an Inbox on this computer.",
      "After:",
      "> **Plannotator Inbox**",
      "> While the person is away, send decisions to the Inbox.",
      "> The person keeps an Inbox on this computer.",
      "- [ ] Add it — agents know when to use the Inbox; every agent reads one more line; can be removed any time",
      "- [ ] Not now — the note stays short, and agents may go on asking in the chat; can be added later",
      "Recommended: Add it",
      "Why: one line is a small price for fewer missed questions.",
      ":::",
    ].join("\n"),
    card: "no Now (nothing is removed); After with the new line marked between its neighbours. Better than `Before: none`, which loses where it goes.",
  },
  {
    title: "Something new, or something removed",
    markdown: [
      ":::question",
      "Show a toast after Plans is turned on?",
      "Plans, the page that lists every plan you review, is ready to ship with a switch in Settings. A toast is a small message that shows for a few seconds. Today nothing happens on screen after the switch, so people look for the page.",
      "Where: The toast after you turn Plans on in Settings.",
      "Before: none",
      "After: Plans is on. [Open Plans](#)",
      "- [ ] Yes — people get straight to the page; one more message on screen; can be removed any time",
      "- [ ] No — nothing pops up, and people must find the page in the sidebar; can be added later",
      "Recommended: Yes",
      "Why: they just asked for the page, so the link helps.",
      ":::",
    ].join("\n"),
    card: "\"New\" and the words. `After: none` instead shows Now and \"Removed\".",
  },
  {
    title: "Several places",
    markdown: [
      ":::question",
      "Reword the line above a file that changed after it was sent?",
      "You opened a changed file and could not tell which version you were reading. When an agent edits a file it already sent you, you can open both versions, and today the line above them does not name the one on screen.",
      "Where: The line above a file you open from a thread.",
      "Where: When you open the file",
      "Before: Changed since Claude Code sent it. [Open the version it sent](#)",
      "After: You are viewing the file as it is now. [Open the version it sent](#)",
      "Where: After you press Open the version it sent",
      "Before: The version Claude Code sent. [Open the file as it is now](#)",
      "After: You are viewing the version Claude Code sent. [Open the file as it is now](#)",
      "- [ ] Yes, both — each line names the version you are reading; both get longer; can be changed back any time",
      "- [ ] Leave both — nothing to do, and the two are still easy to mix up",
      "Recommended: Yes, both",
      "Why: one line alone would still leave you guessing in the other.",
      ":::",
    ].join("\n"),
    card: "the first Where (nothing under it) with a pin; each place under its own small heading. A repeated `Where:` (or `Before:` / `After:`) starts the next place.",
  },
  {
    title: "A set of new strings, each in its own place",
    markdown: [
      ":::question",
      "These two lines for turning Plans on?",
      "Plans, the page that lists every plan you review, ships next and needs its first words. People turn it on in Settings or with a command in the terminal, and today neither place says anything.",
      "Where: The Plans page, under its title, the first time it opens",
      "Before: none",
      "After: Every plan you review lands here, newest first.",
      "Where: The terminal, after plannotator plans",
      "Before: none",
      "After: Plans is on. Opening it in your Inbox…",
      "- [ ] Both — people know in either place what they turned on; can be reworded any time",
      "- [ ] Change some — you write in the note what to say; it ships when the words are done",
      "- [ ] Neither — the two places stay silent, as now; words can be added later",
      "Recommended: Both",
      "Why: a new page with no words looks broken.",
      ":::",
    ].join("\n"),
    card: "each place with its own pin, \"New\" and its words.",
  },
  {
    title: "Versions: each choice its own After",
    markdown: [
      ":::question",
      "New words for the Sync button's tooltip?",
      "Two people on your team asked what Sync does, so I am rewording its tooltip, the small text you see when you rest the mouse on it. Today it does not say with whom you sync.",
      "Where: The tooltip on the Sync button, top right of the toolbar.",
      "Before: Syncs your stuff.",
      "- [ ] Plain — says what goes out and what comes in; the longest; can be changed back any time",
      "  After: Sends your edits to the team and gets theirs.",
      "- [ ] Short — adds only who it is with; still vague about what is synced; can be changed back any time",
      "  After: Syncs your stuff with the team.",
      "- [ ] Leave it — nothing to do, and people keep asking",
      "Recommended: Short",
      "Why: it answers what they asked in the fewest words.",
      ":::",
    ].join("\n"),
    card: "each choice shows its version under its label (marked against today's words); the one choice without an After shows today's words in full, and the separate Now goes. The question's `Before:` needs no `After:` of its own here: the choices' are its After.",
  },
  {
    title: "Versions over several places",
    markdown: [
      ":::question",
      "What should the Sync button and its tooltip say?",
      "Two people on your team asked what Sync does. It sends their edits to everyone and brings in everyone else's; today neither the button nor its tooltip (the small text you see when you rest the mouse on it) says that.",
      "- [ ] Sync with team — both say who it is with; the button gets wider; can be changed back any time",
      "  Where: the button at the top right of the toolbar",
      "  Before: Sync",
      "  After: Sync with team",
      "  Where: the tooltip under that button",
      "  Before: Syncs your stuff.",
      "  After: Syncs your edits with the team.",
      "- [ ] Leave them — nothing to do, and people keep asking",
      "Recommended: Sync with team",
      "Why: the question was who, and the button is where they look first.",
      ":::",
    ].join("\n"),
    card: "under the choice, each place named, with its Now and After. Or give the places at the question's indent and one `After:` per place, in order, under each choice.",
  },
  {
    title: "Pick any: each choice its own change, in pictures",
    markdown: [
      ":::question-multi",
      "Which contrast fixes go in?",
      "You asked that every theme be readable, and I checked them all. In two of them some text is too close in colour to what is behind it. Leave a box empty to keep that theme as it is today.",
      "Where: Two themes, each where the problem shows.",
      "- [ ] Tags on dark themes — tags become readable; they look brighter; can be changed back any time",
      "  Before: ![Now](shots/tags-now.png)",
      "  After: ![After](shots/tags-after.png)",
      "- [ ] Links in Dracula — links stand out; they no longer match Dracula's own purple; can be changed back any time",
      "  Before: ![Now](shots/links-now.png)",
      "  After: ![After](shots/links-after.png)",
      "Recommended: Tags on dark themes and Links in Dracula",
      "Why: both are below the contrast most people can read.",
      ":::",
    ].join("\n"),
    card: "each choice's Now and After pictures side by side under its row; a picture opens full size and never picks. Text works the same way. A picture choice (`- [ ] A — ![alt](path)`) shows its own `After:` in its tile, under its words.",
  },
  {
    title: "Pictures and clips, with words",
    markdown: [
      ":::question",
      "Update a row where it is when a reply arrives?",
      "You said the list moves while you read it. Today, when an agent replies, its row jumps to the top at once and the others shift under your mouse.",
      "Where: The thread list while you read one.",
      "Before: ![Now: the row jumps to the top](shots/today.gif)",
      "After: ![After: the row changes in place](shots/after.gif) The line and dot change; it moves when you press Show.",
      "- [ ] Update in place — nothing moves until you say so; one more press to see the newest first; can be switched back any time",
      "- [ ] Keep it as now — the newest is always on top, and rows still move while you read",
      "Recommended: Update in place",
      "Why: a wrong click on a moving row is the problem you named.",
      ":::",
    ].join("\n"),
    card: "the two side by side (stacked on a phone), each opening full size; words after a picture on its line show under it. A clip is a GIF.",
  },
  {
    title: "A picture of the place, and where it is in the code",
    markdown: [
      ":::question",
      "Rename the Settings heading?",
      "You asked for a sound on every message, and that shipped today. This heading still says it rings only for questions.",
      "Where: Settings → General, the heading over the sound rows.",
      "Shows: ![Settings → General, the heading circled](shots/settings.png)",
      "Source: packages/inbox/components/Settings.tsx:392",
      "Before: When an agent asks you",
      "After: When an agent sends you something",
      "- [ ] Rename it — the heading matches what rings; can be changed back any time",
      "- [ ] Leave it — nothing to do, but people think only questions ring",
      "Recommended: Rename it",
      "Why: the old words are now wrong.",
      ":::",
    ].join("\n"),
    card: "\"See it\" beside the Where opens the picture, with the Source; with no `Shows:` picture, `Source:` stays a plain line.",
  },
];

/** The topic, as printed. */
export const INBOX_BEFORE_AFTER_HELP = [
  "# Before and after: every form",
  "",
  "Printed by `plannotator inbox --help before-after`. For a `:::question` that proposes a change the person can see: words, a screen, code, a setting.",
  "",
  "- `Where: <place>`: what it is and where the person sees it, in their words. Drawn under the question (and its Stakes), with a pin.",
  "- `Before:` / `After:`: the whole sentence, block or screenshot it sits in. The card strikes removed words (red) in Now and marks added words (green) in After; a line that keeps under 40% of its words is shown unmarked, Now dimmed.",
  "",
  "What is read:",
  "",
  "- At the question's indent, a place is drawn when it has a `Before:` and an `After:` (its `Where:` first, optional). A question-level `Before:` with no `After:` is drawn only when choices carry their own `After:` (Versions).",
  "- Under a `- [ ]` choice, a place needs an `After:`; its `Where:` and `Before:` are optional. A choice's lines are indented under it. Lines at the question's indent, even right after the last choice, are the question's own place (drawn when complete) or stay plain text.",
  "- A value is one line: the words after the label, and only that line (a line under it is your own text). More than one line: the label alone, then `> ` lines (keeps lists and headings). Or `![alt](path)` (a GIF for a clip; words after it are its caption), or `none`.",
  "- Anything else stays plain text where you wrote it: a `Where:` alone, a `Before:` with no `After:`, an `After:` with no `Before:` at the question's indent. The lines never change the question's key, and an Inbox without this shows them as text.",
  "",
  ...INBOX_BEFORE_AFTER_FORMS.flatMap((form) => [`## ${form.title}`, "", "```markdown", form.markdown, "```", "", `Card: ${form.card}`, ""]),
  "## Not this",
  "",
  "- `Where: packages/inbox/Settings.tsx:392`: a path says nothing to the person. Say where they see it; the path goes on `Source:`.",
  "- `Before: asks` / `After: sends`: only the changed words. Give the whole sentence or block; the card marks the words.",
  "- A new feature or a prototype (nothing to compare): numbered pictures, or a `Prototype:` line. A choice the person never sees (a library, an internal name): no lines.",
  "- A fenced code block as a value: it stays text. Quote code lines with `> `.",
].join("\n");

/** `plannotator inbox --help plan`: the `:::plan` block's syntax, named at the end of send_message's `INBOX_PLAN_GUIDE`. */
export const INBOX_HELP_PLAN_TOPIC = "plan";

/** The topics `plannotator inbox --help <topic>` prints alone: topic → its help. */
export const INBOX_HELP_TOPICS: Readonly<Record<string, string>> = {
  [INBOX_HELP_BEFORE_AFTER_TOPIC]: INBOX_BEFORE_AFTER_HELP,
  [INBOX_HELP_PLAN_TOPIC]: ["# Plan", "", INBOX_PLAN_HELP].join("\n"),
  [INBOX_HELP_QUESTIONS_TOPIC]: INBOX_QUESTIONS_HELP,
};

/** The main `--help`'s closing list of topics. */
export const INBOX_HELP_TOPICS_LINES: readonly string[] = [
  "## Help topics",
  "",
  "Each prints alone, when you need it:",
  "",
  "- `plannotator inbox --help before-after`: every form of `Where:` / `Before:` / `After:` in a question (several places, versions per choice, pictures, new or removed), each with an example and what the person sees.",
  "- `plannotator inbox --help plan`: the `:::plan` block, a plan the person starts.",
  "- `plannotator inbox --help questions`: every line a question card can carry (Stopped, Holds up, Stakes, Shows, Goal, Assumes, Details, pictures, Where/Before/After, Pros/Cons/Prototype, scenario tables), with the full rules on when to ask.",
];

/**
 * The topic's help for argv after `inbox` (`--help before-after`,
 * `before-after --help`, `help before-after`), or null: one known topic word
 * and a help word, nothing else.
 */
export function inboxHelpTopic(argv: readonly string[]): string | null {
  const helps = argv.filter((a) => a === "--help" || a === "-h" || a === "help");
  const words = argv.filter((a) => a !== "--help" && a !== "-h" && a !== "help");
  if (helps.length === 0 || words.length !== 1) return null;
  return INBOX_HELP_TOPICS[words[0]!] ?? null;
}
