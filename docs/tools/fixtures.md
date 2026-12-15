# Fixture programming tools (FR-03, SU-05)

Module: `src/tools/fixtures.ts`. Tools: `gma3_select`, `gma3_set_attribute`, `gma3_set_color`,
`gma3_set_position`, `gma3_clear_programmer`, and since SU-05 ([SETUP.md](../../SETUP.md), probe record
[su-05-programmer-macos-2.5.1.md](../probes/su-05-programmer-macos-2.5.1.md)) `gma3_set_attributes`,
`gma3_apply_preset` and `gma3_release_attributes`. The SU-05 tools take the same `fixtures` / `use_selection` /
`add_to_selection` target; `gma3_apply_preset` needs bridge 0.27.0 for its read-back.

All five use only the existing bridge ops: `cmd` for every mutation, `objects` for read-only checks and
selection read-back, `children` to list selected members. No Lua is generated, so they work with Lua
execution disabled. Results follow the shared model in `src/results.ts` (outcome, verification, one step
per bridge request).

## Facts about the console these tools rely on

Confirmed in the grandMA3 2.5.1 manual (keyword pages Fixture, Group, SelectFixtures, At, Attribute,
Absolute, Percent, PercentFine, Physical, Natural, Decimal8/16/24, ClearSelection, ClearActive, ClearAll;
"Select Fixtures" operate page):

* `Fixture 1 Thru 5` and `Group 3` run the default function **SelectFixtures**. The manual: *if only
  fixtures are selected, SelectFixtures adds fixtures to the selection; if fixtures are selected and
  activated in the programmer, it replaces the selection.* The result of a plain select therefore
  depends on programmer state (the live run confirmed both: added while nothing was active, replaced once
  values were active). Only `ClearSelection` first makes it deterministic, which is why the set tools send
  it by default for an explicit `fixtures` target and `gma3_select` offers `clear_first`.
* `Attribute "<name>" At Absolute <ValueType> <value>` applies an absolute value to the **current
  selection** in the programmer. Without a value-type keyword the user profile's readout decides what the
  number means; the tools therefore always send the `Absolute` layer and, when a unit is given, an explicit
  value-type keyword (`Percent`, `PercentFine`, `Physical`, `Natural`, `Decimal8`, `Decimal16`, `Decimal24`).
* RGB mixing uses the attributes `ColorRGB_R`, `ColorRGB_G`, `ColorRGB_B` (2.5.1 attribute definitions;
  there is no `ColorAdd_*`). They use the Percent readout, 0..100.
* Pan/Tilt in degrees is the Physical readout (`Attribute "Pan" At Absolute Physical 75.6`).
* `ClearSelection` deselects only. `ClearActive` deactivates values (selection and values stay).
  `ClearAll` clears the selection and discards every programmer value. Plain `Clear` steps through
  them and is never sent.
* The `Selection` object exposes `CountTotalSelected` and `CountFullySelected` (readable through
  `objects`, ref `Selection`); its children are the selected (sub)fixtures. `Count` is a method and not
  usable as a field.
* `Attribute "<name>"` resolves through `ObjectList` to the show's attribute definition, so the existence
  of an attribute *name* can be checked read-only. Whether a particular fixture has that attribute cannot.
* Programmer values are **not** readable through the structured ops. Every set tool reports verification
  `unavailable` with the detail "programmer values are not readable through the structured ops; use
  gma3_programmer (FR-08) when available".

## Rules common to all five tools

* **Explicit targets.** The set tools require exactly one of `fixtures` (range or group) or
  `use_selection: true`. Nothing defaults to the current selection. An explicit `fixtures` target means
  exactly those fixtures: the tool sends `ClearSelection` before selecting them, so fixtures that happened
  to be selected before the call do not receive the values. `add_to_selection: true` is the explicit
  opt-in to keep the existing selection and add to it (then previously selected fixtures also receive the
  values, and the result says so in a warning).
* **Nothing clears the programmer implicitly.** The only `Clear*` commands ever sent are
  `ClearSelection` (by the set tools for an explicit `fixtures` target unless `add_to_selection` is set, and
  by `gma3_select` with `clear_first`) and the command chosen by `gma3_clear_programmer`'s mandatory
  `mode`. `ClearSelection` only deselects; it does not touch programmer values.
* **Serialisation.** Each call runs its whole sequence (pre-checks, commands, read-back) inside the
  server's mutation lock, so two tool calls from this server never interleave their commands. The lock
  orders only this server's own requests: **it does not isolate the sequence from another console
  operator, another MCP server, OSC, or anything else talking to the console at the same time.**
* **Stop at first non-success.** A rejected (`Illegal Command`, `Syntax Error`, ...) or uncertain
  (no/unfamiliar feedback, lost reply) step stops the sequence; later steps are reported `skipped`.
  Nothing is retried. A lost reply after dispatch is `unknown`, not failed.
* **Outcome counts mutations only.** Read-only steps (`resolve_target`, `check_selection`,
  `check_attribute`, `read_selection`, `read_selected`) appear in `steps` but do not make a result
  `partial`: if a pre-check fails nothing was sent and the outcome is `failed`.
* **Zero is a value.** `value: 0`, `red: 0`, `tilt: 0` are sent as `0`.
* Every result carries `selectionChanged` and `programmerValuesChanged` (true only when the
  corresponding command step succeeded) and the serialisation caveat in `warnings`.
* Validation (`src/validate.ts`): `fixtureSelection` allows fixture IDs with sub-IDs, `Thru`, `+`, `-`,
  and the object keywords `Fixture`, `Group`, `Channel`, `Subfixture`; quotes, names and any other token
  are refused. `attributeName` allows `[A-Za-z][A-Za-z0-9_.]*` only. Numbers must be finite.

## gma3_select

Select fixtures by range or group.

| Parameter | Type | Meaning |
| --- | --- | --- |
| `fixtures` | string, required | `"1 Thru 5"`, `"1 + 3 + 5 Thru 8"`, `"Fixture 101.1"`, `"Group 5"`. A bare number list gets the `Fixture` keyword. |
| `clear_first` | boolean, default false | Send `ClearSelection` before selecting. |

Commands, in order:

1. `objects` ref `<fixtures>` (read-only): the expression must resolve to at least one object, otherwise
   the result is `failed` and nothing is sent.
2. `ClearSelection` — only when `clear_first` is true.
3. `<fixtures>` (e.g. `Fixture 1 Thru 5`, `Group 5`).
4. `objects` ref `Selection` fields `CountTotalSelected`, `CountFullySelected` (read-back).
5. `children` ref `Selection` (first 50 members, for information).

Changes the selection: yes (that is its purpose). Clears programmer values: no. Verification: `matched`
when `CountTotalSelected >= 1` after the select, `mismatched` when it is 0, `unavailable` when the count
cannot be read. Exact membership is **not** asserted (subfixture counting and add-vs-replace make an exact
count unreliable); `selected` lists the names read back. Without `clear_first` a warning repeats the
add-vs-replace caveat.

## gma3_set_attribute

Set one attribute to an absolute value.

| Parameter | Type | Meaning |
| --- | --- | --- |
| `fixtures` / `use_selection` | exactly one | Target. |
| `add_to_selection` | boolean, default false | With `fixtures`: skip the `ClearSelection` that otherwise precedes the select, so the target is added to the current selection and previously selected fixtures also receive the values. Invalid with `use_selection`. |
| `verify` | boolean, default true | Read the programmer back and compare per fixture in the unit sent (see Verification). |
| `check_attributes` | boolean, default true | Pre-check small explicit targets against the fixture type's attributes; fail before sending when one lacks the attribute. |
| `attribute` | string, required | `Dimmer`, `Pan`, `Tilt`, `Zoom`, `ColorRGB_R`, `Gobo1`, ... |
| `value` | number, required | Absolute value in `unit`. |
| `unit` | optional enum | `percent` (0..100), `percent_fine` (0..100), `physical` (degrees/Hz/rpm, signed), `natural` (the attribute's natural readout, signed), `decimal8` (0..255 int), `decimal16` (0..65535 int), `decimal24` (0..16777215 int). Omitted: no value-type keyword; the console's current readout applies (a warning says so). |

Negative values are accepted only with `physical` or `natural`: for the other units a leading `-` could be
read as the Minus keyword, so they are refused.

Commands, in order:

1. `objects` ref `Attribute "<attribute>"` (read-only): the name must exist in the show's attribute
   definitions, otherwise `failed` and nothing is sent. This does **not** prove the target fixtures have it.
2. With `use_selection`: `objects` ref `Selection` (read-only): `CountTotalSelected` must be >= 1,
   otherwise `failed` ("nothing is selected"). With `fixtures`: `objects` ref `<fixtures>` must resolve.
2b. With `fixtures` resolving to at most 8 fixtures (`check_attributes`): `fixtureAttributes` per fixture
   (read-only); a fixture without the attribute fails the call before anything is sent.
3. With `fixtures` (unless `add_to_selection`): `ClearSelection`.
4. With `fixtures`: `<fixtures>` (selects them; with `add_to_selection` see add-vs-replace above and a
   warning is added).
5. `Attribute "<attribute>" At Absolute [<Unit keyword>] <value>` — e.g.
   `Attribute "Dimmer" At Absolute Percent 75`, `Attribute "Pan" At Absolute Physical -45.5`,
   `Attribute "Zoom" At Absolute 50` (no unit).
6. `programmer` op, scope `selection` (read-only), plus up to 8 follow-up `programmer` calls with scope
   `fixtures` for compound fixtures: the read-back described below.

Changes the selection: **yes when `fixtures` is given** (the fixtures are selected and remain selected);
no with `use_selection`. Clears programmer values: never.

Verification (`verify`, default true): after the set command, still inside the lock span, the tool reads the
programmer for the current selection through the `programmer` bridge op and compares every selected fixture:

* The `programmer` op lists, for every scanned (sub)fixture, the attributes it has. Every (sub)fixture that
  **has** an expected attribute must hold a matching row for it; cells that do not have the attribute are not
  judged, a sibling cell's value never satisfies another cell, and a fixture none of whose (sub)fixtures has the
  attribute is a **mismatch** (the console answers `OK` even then). The scan is read page by page until every
  reported row has been fetched; if it cannot be completed, verification is `unavailable`, not a partial match.
* Values are compared in the unit that was sent, as percent of the attribute range with a tolerance of
  0.5 % (8-bit DMX quantisation is 0.39 %): `percent`/`percent_fine` directly; `physical` (and `degrees` in `gma3_set_position`) converted through the fixture's own channel
  function range (`physicalFrom`..`physicalTo` from the same row); `natural` and no unit through the
  attribute's natural readout (`Percent` or `Physical`). When a range or readout is unknown the result is
  `unavailable`, not a guess. A multi-step phaser on the attribute is a mismatch (it is not the static value).
* `decimal8/16/24` values are compared exactly, as DMX values: the row's raw 24-bit value (`valueRaw`) is cut to
  its top 8, 16 or 24 bits (SU-11). The row's percent is a share of the attribute's channel-function range, not of
  the whole channel: Decimal8 104 on a colour wheel whose first function covers DMX 0..127 reads 81.89 %, and a
  value in a later function reads above 100 %. A mismatch names the DMX value read
  (`Color1 reads 105 decimal8 (DMX 0x696969, …)`); a row without a raw value is `unavailable`
  ([probe](../probes/su-11-decimal-readback-macos-2.5.1.md)).
* A compound fixture appears in the selection only as its parent while the values live on its cells, so a
  parent that lacks the attribute itself gets one follow-up scan of itself and its cells (at most 8 per call),
  and each cell that has the attribute is then judged on its own rows.
* `matched` requires every applicable (sub)fixture to pass, every scan to be complete and fully paginated, and
  the fixture list not to be truncated; otherwise `unavailable` (also on a plugin older than 0.3.4, which does
  not report per-subfixture attributes). The result's `programmerReadBack` summarises fixtures, cells and rows
  checked and follow-up scans.

Pre-check (`check_attributes`, default true): an explicit `fixtures` target that resolves to at most 8
fixtures is checked against each fixture type's attribute list (`fixtureAttributes` op, parent plus the first
4 cells of a compound fixture) before anything is sent. A fixture that demonstrably lacks the attribute fails
the call with nothing sent. When discovery was only partial (more than 4 cells, more than 500 attributes, a
cell that could not be read) absence is **not established**: the call proceeds with a warning and the read-back
decides. Groups, larger targets and old plugins skip the pre-check with a warning.

## gma3_set_color

Set RGB or HSB colour on an explicit target.

| Parameter | Type | Meaning |
| --- | --- | --- |
| `fixtures` / `use_selection` / `add_to_selection` / `verify` / `check_attributes` | as above | Target and verification. |
| `red`, `green`, `blue` | number 0..100 | Percent of `ColorRGB_R`, `ColorRGB_G`, `ColorRGB_B`. Give all three, or give HSB instead. |
| `hue`, `saturation`, `brightness` | number (`hue` 0..360 deg; `saturation`, `brightness` 0..100 %) | Converted to `ColorRGB_R/G/B` percent before sending (RGB-only fixtures and cells reject `HSB_Hue` even though the attribute definition exists). Reported in a `convert_hsb` step and read back as RGB. Mutually exclusive with `red`/`green`/`blue`. |

Commands: target steps as in `gma3_set_attribute` (2–4), an optional `convert_hsb` read step when HSB input was given, then

5. `Attribute "ColorRGB_R" At Absolute Percent <red>`
6. `Attribute "ColorRGB_G" At Absolute Percent <green>`
7. `Attribute "ColorRGB_B" At Absolute Percent <blue>`

A rejected component stops the sequence: e.g. red accepted, green rejected → `partial`, blue `skipped`.
Selection / programmer impact as for `gma3_set_attribute`. Only the documented `ColorRGB_*` attributes are
supported (no colour wheels, no CMY, no `ColorAdd_*`). Small explicit targets are pre-checked against the
fixture type's attributes (`check_attributes`), and programmer read-back (`verify`, default true) compares
`ColorRGB_R`, `ColorRGB_G` and `ColorRGB_B` in percent for each targeted fixture (and its cells).

## gma3_set_position

Set Pan and/or Tilt with explicit units.

| Parameter | Type | Meaning |
| --- | --- | --- |
| `fixtures` / `use_selection` / `add_to_selection` / `verify` / `check_attributes` | as above | Target and verification. Degrees are verified through each fixture's own Pan/Tilt range. |
| `pan`, `tilt` | number, at least one | Values in `unit`. Degrees are limited to -720..720, percent to 0..100. |
| `unit` | `"degrees"` or `"percent"`, required | `degrees` → `Physical` keyword; `percent` → `Percent` keyword. |

Commands: target steps (2–4 above), then `Attribute "Pan" At Absolute Physical <pan>` (or `Percent`),
then `Attribute "Tilt" At Absolute Physical <tilt>`. Pan first; a rejected pan skips tilt. Selection /
programmer impact and verification as for `gma3_set_attribute`. Degrees are the fixture's physical range
as defined in its fixture type (e.g. Pan -225..225); values outside it are left to the console.

## gma3_clear_programmer

| `mode` | Command | Effect (manual) | Verification |
| --- | --- | --- | --- |
| `selection` | `ClearSelection` | deselects all fixtures; programmer values stay | `Selection.CountTotalSelected == 0` |
| `active` | `ClearActive` | deactivates all programmer values; selection and values stay | `unavailable` (values not readable) |
| `all` | `ClearAll` | clears the selection and discards every programmer value | `Selection.CountTotalSelected == 0` |

`mode` is mandatory; the tool never chooses for you and never sends plain `Clear`. One command per call.

## gma3_set_attributes (SU-05)

A whole look on one target in one call. `intensity` (0..100 %) is sent as `At <value>`, the Dimmer attribute.
`values` is a list of up to 32 `{attribute, value, unit?}`, each sent as `Attribute "<name>" At Absolute
[<unit keyword>] <value>`, in the order given and with the same units and range rules as `gma3_set_attribute`. An
attribute may appear once, and Dimmer cannot be given together with `intensity`.

Pre-checks: each attribute exists in the show; small explicit targets are checked against the fixture types'
attributes (`check_attributes`). The commands stop at the first one the console rejects (partial result). Read-back
judges every targeted fixture and cell per attribute, as `gma3_set_attribute` does.

Setting one colour attribute activates the fixture's whole colour group in the programmer, with the other mix
channels at their defaults (KB-17), so the programmer can hold more rows than attributes sent.

## gma3_apply_preset (SU-05)

`pool` and `preset` (a number, or a name): `At Preset <pool>.<number>` or `At Preset <pool>."<name>"`.

| Step | |
| --- | --- |
| `check_preset` | The preset exists (`objects`), and its address is kept for the read-back. The console answers `OK` and changes nothing for a missing preset |
| target steps | ClearSelection and the select, or the current selection; the selection must not be empty (the console answers `OK` and changes nothing for an empty one) |
| `apply_preset` | `At Preset ...` |
| read-back | Every selected fixture, or its cells, holds programmer values linked to the preset |

The link is the channel's `abs_preset` from `GetProgPhaser`, which the programmer op reports as `absPreset` per row
since bridge 0.27.0. A preset applies to every fixture that has its attributes, whatever type it was stored from. A
fixture the preset holds nothing for is a mismatch. The link proves the recall reached the channel; it survives a
later manual value, so it is checked right after the recall.

## gma3_release_attributes (SU-05)

`attributes` sends `Off Attribute "A" + "B"`; `all: true` sends `Off Attribute Thru`, which releases every value of
the target and leaves it selected. `Off Selection` and `Off Fixture N` are not used: with a compound fixture selected as
its parent they release nothing, because its values live on its cells; `Off Attribute` follows the selection down to
the cells.

`Off Attribute` is scoped to the selection, but with nothing selected it releases the attributes from **every**
fixture. So the tool refuses unless the target is selected (the selection count is checked after the select).

Read-back compares the whole programmer (scope `all`) before and after. The released values must be gone from the
target fixtures and their cells, and every other value must be unchanged: a value released from, changed on or added
to a fixture outside the target is a mismatch. Rows are compared by their whole content (value, steps, phaser timing,
masks, preset links), since a multi-step phaser has no single value. The target is the selected (sub)fixture indices
plus their cells, which come from a scan of the selected fixtures: the whole-programmer scan reports a cell's FID as
`None` and does not name its parent.

## Live test

`test/live/fixtures.live.ts` (run with `GMA3_LIVE=1 npm run test:live` against a disposable show with
fixtures 1 Thru 5 patched, see `test/live/README.md`). It:

1. `ClearAll`, asserts `CountTotalSelected == 0`.
2. `gma3_select "1 Thru 5"` → asserts `succeeded`, `matched`, count 5.
3. `gma3_select "Fixture 1"` without `clear_first` → prints whether the console added (5) or replaced (1).
4. `gma3_set_attribute` Dimmer 50 % on `fixtures: "1 Thru 5"` → `ClearSelection` then select, `succeeded`,
   every `cmd` feedback `OK`, count exactly 5.
5. `gma3_set_color` 100/0/0 and `gma3_set_position` pan 10°, tilt 20° on `use_selection` → never
   `unknown`; prints the summary when the fixtures lack those attributes.
6. Asserts the selection is still 5 (no set tool clears it); repeats step 3 with active values present.
7. `gma3_clear_programmer mode: "all"` → `succeeded`, `matched`, count 0.

Objects touched: the current user profile's selection and programmer only. Nothing is stored or saved.
