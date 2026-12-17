# Credit CCLI Plugin

Adds presentation credit helpers:

- Replaces `:ccli:` tokens with the configured CCLI license number.
- Converts `:credits:` YAML blocks into `<cite class="attrib">...</cite>` markup.
- Adds :ATTRIB: Macros for CCLI Number and copyright info.

## Settings

In Settings -> Plugin Manager -> `credit_ccli`:

Be sure to set your `CCLI License Number` to your church's actual CCLI license number.
This plugin is provided for convenience, it does not automatically give you permission
to use copyright songs!

---

## Importing from SongSelect

REVELation does not automatically integrate with SongSelect; however, it extends the
"Smart Paste" feature in the presentation builder to build slides from copied lyrics.

In SongSelect, copy the song lyrics using the "copy" link next to the song title.

In the builder, use the "Smart Paste" option from the tools menu to paste lyrics as
slides.

---

## Credits Block

Use YAML to add song metadata on your title slide. This metadata will be fomratted
as a credit block in your slide presentation, including your CCLI license number if
applicable:

```yaml
:credits:
  words: Ron Hamilton
  music: Ron Hamilton
  year: 1981
  copyright: Majesty Music
  cclisong: 72439
  license: ccli
```

In the Rich Builder, open the Animation menu (shooting-star button) and choose
**CCLI Credits…** under *Plugin Blocks* to fill in the block with a form. Clicking an
existing `:credits:` card opens the same form. (Saving from the form re-writes the YAML,
so key order may change and YAML comments are not kept.)

## Automatic Macros

Credits block will automatically set macros to display attribution for your CCLI
License number and the song copyright holder. Keep that in mind, as it could
reset macros set on previous slides, and also create macros that need to be 
reset manually at the song end.
---

## CCLI Usage Log and Report

When this plugin is enabled, REVELation logs each CCLI song shown on this machine's presentation
screens, so you can fill in your CCLI report. A song is detected from its `:credits:` block with
`license: ccli` (and ideally `cclisong:`). Put the credits block on the song's first slide. SongSelect
Smart Paste also puts it on the last slide, which marks where the song ends.

**What is logged:** the main presentation window and any additional screens (virtual peers),
whether the presentation was opened here, pushed from here, or pushed to this machine by a master
(the master's name is recorded). The builder's preview pane is never logged; pushing to peers from
the builder is logged like any other push. Each entry also records how long the song was on screen
and how many of its slides were shown.

**Paging through songs is not logged.** A song is logged only after it has been on screen for 20
seconds (counting all its slides), so if you open a song and move to another one within 20 seconds,
only the one you stay on is logged. Change this in the plugin settings (*Seconds a song must be on
screen before it is logged*).

**One singing counts once.** All windows on this machine showing the same song, with no gap longer
than 10 minutes, are one use. Build your report from **one** machine's log (usually the computer
driving the main screen): adding up several machines' logs would count the same singing twice.

**CCLI mode.** The badge at the top of the presentation list shows the mode, **Pre-service** or
**Performance**. Click it to switch. Entries logged in Pre-service mode (on this machine, or on the
master that pushed the presentation) are left out of reports unless you tick *Include pre-service*.
The mode is saved per profile, so a "Rehearsal" profile can stay in Pre-service.

**Report.** Click the badge, then **CCLI usage report…**. Choose a date range (the default is the last six
months), an optional extra minimum of seconds on screen (default 0, since the 20-second rule above already
applies), and which kinds of screens to count. You can untick a single use to leave it out. **Export CSV** saves one
row per song with the number of times it was used. Songs that have no CCLI number are flagged.

The log is `ccli-usage-log.jsonl` in the app's user-data folder (**Show log file** opens it). Logging
can be turned off in Settings → Plugin Manager → `credit_ccli`.

Requirements: on a follower, the pushed page runs the master's copy of this plugin, so both the master
and the follower need a version with usage logging (and the plugin enabled on the follower).
